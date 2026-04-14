import { revokeWorkspaceInvite } from "@repo/database";
import { NextResponse } from "next/server";
import { requireAccessManagementAccess } from "@/lib/settings-auth";

export const DELETE = async (
	_request: Request,
	context: { params: Promise<{ inviteId: string }> },
) => {
	try {
		const { userId, workspaceId } = await requireAccessManagementAccess();
		const { inviteId } = await context.params;
		const overview = await revokeWorkspaceInvite({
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

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_invite_revoke_failed",
			},
			{ status: 400 },
		);
	}
};
