import {
	getWorkspaceAccessSettings,
	createWorkspaceInvite,
} from "@repo/database";
import { NextResponse } from "next/server";
import { requireAccessManagementAccess } from "@/lib/settings-auth";
import { workspaceInviteCreateSchema } from "@/lib/settings-schemas";

/**
 * GET /api/workspace/members
 *
 * List workspace members and invites.
 * Restricted to workspace owners and admins.
 */
export const GET = async () => {
	try {
		const { workspaceId } = await requireAccessManagementAccess();
		const access = await getWorkspaceAccessSettings(workspaceId);

		return NextResponse.json({ access });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_members_list_failed",
			},
			{ status: 400 },
		);
	}
};

/**
 * POST /api/workspace/members
 *
 * Invite a new workspace member.
 * Restricted to workspace owners and admins.
 */
export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireAccessManagementAccess();
		const payload = workspaceInviteCreateSchema.parse(await request.json());
		const overview = await createWorkspaceInvite({
			actorUserId: userId,
			email: payload.email,
			role: payload.role,
			expiresInDays: payload.expiresInDays,
			workspaceId,
		});

		return NextResponse.json({ overview });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_invite_create_failed",
			},
			{ status: 400 },
		);
	}
};
