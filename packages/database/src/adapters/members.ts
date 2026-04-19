import type {
	WorkspaceAccessSettings,
	WorkspaceInviteStatus,
	WorkspaceInviteSummary,
	WorkspaceMemberRole,
	WorkspaceMemberSummary,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
	Database,
	Json,
	Row,
} from "../../types";

import { addHours, expectData, nowIso } from "./shared";
import { normalizeEmail } from "./workspaces";
import { insertAuditLog, writeAuditLogInSupabase } from "./messages";

// ─── MEMBERS domain ───

export const _readWorkspaceMembership = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
	},
) => {
	const existingMember = await admin
		.from("workspace_members")
		.select("role, created_at")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId)
		.maybeSingle();

	if (existingMember.error) {
		throw existingMember.error;
	}

	return existingMember.data;
};


export const resolveUserEmailById = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<string> => {
	const response = await admin.auth.admin.getUserById(userId);

	if (response.error) {
		return userId;
	}

	return response.data.user.email ?? userId;
};

export const upsertWorkspaceMembership = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
		readonly role: WorkspaceMemberRole;
	},
) => {
	const memberCountResult = await admin
		.from("workspace_members")
		.select("user_id", {
			count: "exact",
			head: true,
		})
		.eq("workspace_id", input.workspaceId);

	if (memberCountResult.error) {
		throw memberCountResult.error;
	}

	const upsert = await admin.from("workspace_members").upsert(
		{
			workspace_id: input.workspaceId,
			user_id: input.userId,
			role: input.role as Database["public"]["Enums"]["member_role"],
		},
		{
			onConflict: "workspace_id,user_id",
			ignoreDuplicates: true,
		},
	);

	if (upsert.error) {
		throw upsert.error;
	}

	return {
		isFirstMember: (memberCountResult.count ?? 0) === 0,
		role: input.role,
	};
};

export const listWorkspaceMembersInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<readonly WorkspaceMemberSummary[]> => {
	const result = await admin
		.from("workspace_members")
		.select("user_id, role, created_at")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });

	const rows = expectData(result.data, result.error, "list workspace members");
	const members = await Promise.all(
		rows.map(async (row) => ({
			userId: row.user_id,
			email: await resolveUserEmailById(admin, row.user_id),
			role: row.role as WorkspaceMemberRole,
			joinedAt: row.created_at,
		})),
	);

	return members;
};

export const ensureWorkspaceRoleCanMutateMembers = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly actorUserId: string;
	},
): Promise<void> => {
	const actorMembershipResult = await admin
		.from("workspace_members")
		.select("role")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.actorUserId)
		.maybeSingle();
	if (actorMembershipResult.error) {
		throw new Error(
			`load actor workspace membership: ${actorMembershipResult.error.message}`,
		);
	}
	if (!actorMembershipResult.data) {
		throw new Error("forbidden");
	}
	const actorRole = actorMembershipResult.data.role;
	if (actorRole !== "owner" && actorRole !== "admin") {
		throw new Error("forbidden");
	}
};

export const loadWorkspaceMemberRole = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
		readonly actionLabel: string;
	},
): Promise<WorkspaceMemberRole> => {
	const membershipResult = await admin
		.from("workspace_members")
		.select("role")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId)
		.maybeSingle();
	if (membershipResult.error) {
		throw new Error(
			`load workspace member for ${input.actionLabel}: ${membershipResult.error.message}`,
		);
	}
	if (!membershipResult.data) {
		throw new Error("workspace_member_not_found");
	}
	return membershipResult.data.role as WorkspaceMemberRole;
};

export const ensureOwnerDemotionSafe = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly targetRole: WorkspaceMemberRole;
	},
): Promise<void> => {
	if (input.targetRole !== "owner") {
		return;
	}
	const ownerCountResult = await admin
		.from("workspace_members")
		.select("user_id", { count: "exact", head: true })
		.eq("workspace_id", input.workspaceId)
		.eq("role", "owner");
	if (ownerCountResult.error) {
		throw new Error(
			`count workspace owners: ${ownerCountResult.error.message}`,
		);
	}
	if ((ownerCountResult.count ?? 0) <= 1) {
		throw new Error("workspace_owner_last_member");
	}
};

export const _countWorkspaceMembersInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
) => {
	const result = await admin
		.from("workspace_members")
		.select("user_id", {
			count: "exact",
			head: true,
		})
		.eq("workspace_id", workspaceId);

	if (result.error) {
		throw result.error;
	}

	return result.count ?? 0;
};

export const mapWorkspaceInviteRow = (
	row: Row<"workspace_invites">,
): WorkspaceInviteSummary => ({
	id: row.id,
	email: row.email,
	role: row.role as WorkspaceMemberRole,
	status: row.status as WorkspaceInviteStatus,
	createdAt: row.created_at,
	expiresAt: row.expires_at ?? undefined,
});

export const listWorkspaceInvitesInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<readonly WorkspaceInviteSummary[]> => {
	const result = await admin
		.from("workspace_invites")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });

	const rows = expectData(result.data, result.error, "list workspace invites");
	return rows.map(mapWorkspaceInviteRow);
};

export const getWorkspaceAccessSettingsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const [members, invites] = await Promise.all([
		listWorkspaceMembersInSupabase(admin, workspace.id),
		listWorkspaceInvitesInSupabase(admin, workspace.id),
	]);

	return {
		provisioningMode: "invite_only",
		members,
		invites,
	};
};

export const createWorkspaceInviteInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly email: string;
		readonly role: Exclude<WorkspaceMemberRole, "owner">;
		readonly expiresInDays?: number;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const email = normalizeEmail(input.email);
	const existingMembers = await listWorkspaceMembersInSupabase(
		admin,
		workspace.id,
	);

	if (
		existingMembers.some((member) => normalizeEmail(member.email) === email)
	) {
		throw new Error("workspace_member_already_exists");
	}

	const expiresAt =
		typeof input.expiresInDays === "number" && input.expiresInDays > 0
			? addHours(nowIso(), input.expiresInDays * 24)
			: addHours(nowIso(), 24 * 14);
	const existing = await admin
		.from("workspace_invites")
		.select("id")
		.eq("workspace_id", workspace.id)
		.eq("email", email)
		.eq("status", "pending")
		.maybeSingle();

	if (existing.error) {
		throw new Error(`load workspace invite: ${existing.error.message}`);
	}

	if (existing.data) {
		const update = await admin
			.from("workspace_invites")
			.update({
				role: input.role as Database["public"]["Enums"]["member_role"],
				invited_by_user_id: input.actorUserId,
				expires_at: expiresAt,
				updated_at: nowIso(),
			})
			.eq("id", existing.data.id);

		if (update.error) {
			throw new Error(`update workspace invite: ${update.error.message}`);
		}
	} else {
		const insert = await admin.from("workspace_invites").insert({
			workspace_id: workspace.id,
			email,
			role: input.role as Database["public"]["Enums"]["member_role"],
			status: "pending",
			invited_by_user_id: input.actorUserId,
			expires_at: expiresAt,
			accepted_by_user_id: null,
			accepted_at: null,
			revoked_at: null,
		});

		if (insert.error) {
			throw new Error(`create workspace invite: ${insert.error.message}`);
		}
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.invite.created",
		entityType: "workspace_invite",
		summary: `Created ${input.role} invite for ${email}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};


export const revokeWorkspaceInviteInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly inviteId: string;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const revoke = await admin
		.from("workspace_invites")
		.update({
			status: "revoked",
			revoked_at: nowIso(),
			updated_at: nowIso(),
		})
		.eq("workspace_id", workspace.id)
		.eq("id", input.inviteId)
		.eq("status", "pending");

	if (revoke.error) {
		throw new Error(`revoke workspace invite: ${revoke.error.message}`);
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.invite.revoked",
		entityType: "workspace_invite",
		entityId: input.inviteId,
		summary: `Revoked workspace invite ${input.inviteId}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};


export const removeWorkspaceMemberFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly targetUserId: string;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;

	// Prevent self-removal via this path (the caller should handle that UX).
	if (input.actorUserId === input.targetUserId) {
		throw new Error("cannot_remove_self");
	}

	await ensureWorkspaceRoleCanMutateMembers(admin, {
		workspaceId: workspace.id,
		actorUserId: input.actorUserId,
	});

	const targetRole = await loadWorkspaceMemberRole(admin, {
		workspaceId: workspace.id,
		userId: input.targetUserId,
		actionLabel: "removal",
	});
	await ensureOwnerDemotionSafe(admin, {
		workspaceId: workspace.id,
		targetRole,
	});

	// Delete the workspace_members row.
	const del = await admin
		.from("workspace_members")
		.delete()
		.eq("workspace_id", workspace.id)
		.eq("user_id", input.targetUserId);

	if (del.error) {
		throw new Error(`remove workspace member: ${del.error.message}`);
	}

	// Invalidate all active sessions for the removed user so they are signed
	// out immediately on the next request, regardless of token expiry.
	const { error: signOutError } = await admin.auth.admin.signOut(
		input.targetUserId,
		"global",
	);
	if (signOutError) {
		// Log but do not throw — the membership row is already gone; the
		// session will expire on its own within the configured timebox.
		console.warn(
			`[removeWorkspaceMember] Failed to invalidate sessions for user ${input.targetUserId}: ${signOutError.message}`,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.member.removed",
		entityType: "workspace_member",
		entityId: input.targetUserId,
		summary: `Removed workspace member ${input.targetUserId}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};


export const updateWorkspaceMemberRoleInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly targetUserId: string;
		readonly role: Exclude<WorkspaceMemberRole, "owner">;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;

	if (input.actorUserId === input.targetUserId) {
		throw new Error("cannot_update_self");
	}

	await ensureWorkspaceRoleCanMutateMembers(admin, {
		workspaceId: workspace.id,
		actorUserId: input.actorUserId,
	});

	const targetRole = await loadWorkspaceMemberRole(admin, {
		workspaceId: workspace.id,
		userId: input.targetUserId,
		actionLabel: "role update",
	});
	await ensureOwnerDemotionSafe(admin, {
		workspaceId: workspace.id,
		targetRole,
	});

	const updateResult = await admin
		.from("workspace_members")
		.update({
			role: input.role as Database["public"]["Enums"]["member_role"],
		})
		.eq("workspace_id", workspace.id)
		.eq("user_id", input.targetUserId)
		.neq("role", input.role as Database["public"]["Enums"]["member_role"]);
	if (updateResult.error) {
		throw new Error(
			`update workspace member role: ${updateResult.error.message}`,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.member.role.updated",
		entityType: "workspace_member",
		entityId: input.targetUserId,
		summary: `Updated workspace member ${input.targetUserId} role to ${input.role}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};


export const acceptMatchingInviteInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
		readonly email: string;
	},
): Promise<WorkspaceMemberRole | null> => {
	const inviteResult = await admin
		.from("workspace_invites")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("email", normalizeEmail(input.email))
		.eq("status", "pending")
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (inviteResult.error) {
		throw inviteResult.error;
	}

	const invite = inviteResult.data;

	if (!invite) {
		return null;
	}

	if (invite.expires_at && Date.parse(invite.expires_at) < Date.now()) {
		const expireResult = await admin
			.from("workspace_invites")
			.update({
				status: "expired",
				updated_at: nowIso(),
			})
			.eq("id", invite.id);

		if (expireResult.error) {
			throw expireResult.error;
		}

		return null;
	}

	const acceptResult = await admin.rpc("accept_workspace_invite", {
		target_invite_id: invite.id,
		target_user_id: input.userId,
	});

	if (acceptResult.error) {
		throw acceptResult.error;
	}

	const acceptedRole =
		typeof acceptResult.data === "string"
			? (acceptResult.data as WorkspaceMemberRole)
			: null;

	if (!acceptedRole) {
		return null;
	}

	await insertAuditLog(admin, {
		workspaceId: input.workspaceId,
		actorType: "operator",
		action: "workspace.invite.accepted",
		entityType: "workspace_invite",
		entityId: invite.id,
		summary: `Accepted workspace invite for ${invite.email}.`,
	});

	return acceptedRole;
};
