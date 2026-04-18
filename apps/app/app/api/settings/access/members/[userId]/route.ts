import {
	removeWorkspaceMember,
	updateWorkspaceMemberRole,
} from "@repo/database";
import { NextResponse } from "next/server";
import { requireAccessManagementAccess } from "@/lib/settings-auth";
import { workspaceMemberRoleUpdateSchema } from "@/lib/settings-schemas";

/**
 * DELETE /api/settings/access/members/:userId
 *
 * Remove an active workspace member. After deleting the membership row the
 * handler invalidates all of the target user's Supabase sessions globally so
 * they are signed out immediately (HIPAA §164.312(a)(2)(i)).
 *
 * Restricted to workspace owners and admins.
 */
export const DELETE = async (
	_request: Request,
	context: { params: Promise<{ userId: string }> },
) => {
	try {
		const { userId: actorUserId, workspaceId } =
			await requireAccessManagementAccess();
		const { userId: targetUserId } = await context.params;

		if (actorUserId === targetUserId) {
			return NextResponse.json(
				{ error: "cannot_remove_self" },
				{ status: 400 },
			);
		}

		const overview = await removeWorkspaceMember({
			actorUserId,
			targetUserId,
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

		if (
			error instanceof Error &&
			error.message === "workspace_owner_last_member"
		) {
			return NextResponse.json(
				{ error: "workspace_owner_last_member" },
				{ status: 409 },
			);
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_member_remove_failed",
			},
			{ status: 400 },
		);
	}
};

/**
 * PATCH /api/settings/access/members/:userId
 *
 * Alpha role management path. Owner role changes remain restricted and are
 * handled separately (future owner-transfer flow).
 */
export const PATCH = async (
	request: Request,
	context: { params: Promise<{ userId: string }> },
) => {
	try {
		const { userId: actorUserId, workspaceId } =
			await requireAccessManagementAccess();
		const { userId: targetUserId } = await context.params;
		const payload = workspaceMemberRoleUpdateSchema.parse(await request.json());

		if (payload.role === "owner") {
			return NextResponse.json(
				{ error: "owner_role_update_requires_transfer_flow" },
				{ status: 400 },
			);
		}

		if (actorUserId === targetUserId) {
			return NextResponse.json(
				{ error: "cannot_update_self" },
				{ status: 400 },
			);
		}

		const overview = await updateWorkspaceMemberRole({
			actorUserId,
			targetUserId,
			role: payload.role,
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

		if (
			error instanceof Error &&
			error.message === "workspace_owner_last_member"
		) {
			return NextResponse.json(
				{ error: "workspace_owner_last_member" },
				{ status: 409 },
			);
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_member_role_update_failed",
			},
			{ status: 400 },
		);
	}
};
