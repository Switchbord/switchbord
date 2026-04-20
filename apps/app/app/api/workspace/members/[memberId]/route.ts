import {
	removeWorkspaceMember,
	updateWorkspaceMemberRole,
} from "@repo/database";
import { NextResponse } from "next/server";
import { requireAccessManagementAccess } from "@/lib/settings-auth";
import { workspaceMemberRoleUpdateSchema } from "@/lib/settings-schemas";

/**
 * PATCH /api/workspace/members/:memberId
 *
 * Update a workspace member's role.
 * Restricted to workspace owners and admins.
 */
export const PATCH = async (
	_request: Request,
	context: { params: Promise<{ memberId: string }> },
) => {
	try {
		const { userId: actorUserId, workspaceId } =
			await requireAccessManagementAccess();
		const { memberId: targetUserId } = await context.params;
		const payload = workspaceMemberRoleUpdateSchema.parse(await _request.json());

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

/**
 * DELETE /api/workspace/members/:memberId
 *
 * Remove a workspace member.
 * Restricted to workspace owners and admins.
 */
export const DELETE = async (
	_request: Request,
	context: { params: Promise<{ memberId: string }> },
) => {
	try {
		const { userId: actorUserId, workspaceId } =
			await requireAccessManagementAccess();
		const { memberId: targetUserId } = await context.params;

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
