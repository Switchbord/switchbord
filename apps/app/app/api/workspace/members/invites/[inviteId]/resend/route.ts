import { resendWorkspaceInvite } from "@repo/database";
import { NextResponse } from "next/server";
import { requireAccessManagementAccess } from "@/lib/settings-auth";

/**
 * POST /api/workspace/members/invites/:inviteId/resend
 *
 * Resend a pending workspace invite — resets expiry and sends email.
 * Restricted to workspace owners and admins.
 */
export const POST = async (
	_request: Request,
	context: { params: Promise<{ inviteId: string }> },
) => {
	try {
		const { userId, workspaceId } = await requireAccessManagementAccess();
		const { inviteId } = await context.params;
		const overview = await resendWorkspaceInvite({
			actorUserId: userId,
			inviteId,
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

		if (error instanceof Error && error.message === "invite_not_pending") {
			return NextResponse.json(
				{ error: "invite_not_pending" },
				{ status: 400 },
			);
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_invite_resend_failed",
			},
			{ status: 400 },
		);
	}
};
