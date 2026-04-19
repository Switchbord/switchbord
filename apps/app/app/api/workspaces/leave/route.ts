import { removeWorkspaceMember } from "@repo/database";
import { auth } from "@repo/auth/server";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

/**
 * POST /api/workspaces/leave
 *
 * Self-service "leave workspace" endpoint. The calling user removes their own
 * membership from the specified workspace. Owners cannot leave if they are the
 * last owner (sole-owner guard).
 */
export const POST = async (request: Request) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		const body = (await request.json()) as { workspaceId?: string };
		const targetWorkspaceId = body.workspaceId;

		if (!targetWorkspaceId) {
			return NextResponse.json(
				{ error: "workspace_id_required" },
				{ status: 400 },
			);
		}

		// Verify the user is a member of the target workspace
		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
			request,
		});

		// Check membership — the resolver only returns the active workspace,
		// so we need to also verify against the target workspace.
		// We'll attempt the removal and let the DB layer enforce the sole-owner guard.
		const overview = await removeWorkspaceMember({
			actorUserId: authState.userId,
			targetUserId: authState.userId,
			workspaceId: targetWorkspaceId,
		});

		return NextResponse.json({ success: true, overview });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		if (
			error instanceof Error &&
			error.message === "workspace_owner_last_member"
		) {
			return NextResponse.json(
				{ error: "sole_owner_cannot_leave" },
				{ status: 409 },
			);
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_leave_failed",
			},
			{ status: 400 },
		);
	}
};
