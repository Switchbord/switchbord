import type {
	WorkspaceAccessSettings,
	WorkspaceInviteStatus,
	WorkspaceInviteSummary,
	WorkspaceMemberRole,
	WorkspaceMemberSummary,
} from "@repo/domain";
import { type SendInviteEmailInput, sendInviteEmail } from "@repo/email";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";
import { createTtlReadCache } from "../read-cache";
import { memoizeInRequest } from "../request-scope";
import { insertAuditLog } from "./messages";
import { addHours, expectData, nowIso } from "./shared";
import { normalizeEmail } from "./workspaces";

// ─── MEMBERS domain ───

const normalizeProfileText = (value: unknown) =>
	typeof value === "string" ? value.trim() : "";

const extractNamePartsFromMetadata = (
	metadata: Record<string, unknown> | null | undefined,
) => {
	const firstName = normalizeProfileText(
		metadata?.first_name ?? metadata?.firstName,
	);
	const lastName = normalizeProfileText(
		metadata?.last_name ?? metadata?.lastName,
	);
	return { firstName, lastName };
};

export const applyWorkspaceMemberProfileFromMetadata = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
		readonly metadata?: Record<string, unknown> | null;
	},
): Promise<void> => {
	const { firstName, lastName } = extractNamePartsFromMetadata(input.metadata);
	if (!firstName && !lastName) return;

	// biome-ignore lint/suspicious/noExplicitAny: first_name/last_name columns were added by migration and generated types can lag.
	const result = await (admin as any)
		.from("workspace_members")
		.update({
			...(firstName ? { first_name: firstName } : {}),
			...(lastName ? { last_name: lastName } : {}),
		})
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId);

	if (result.error) {
		throw new Error(`update workspace member profile: ${result.error.message}`);
	}
};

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

// Member emails come from one Supabase Auth admin call per user. They change
// very rarely, so each process keeps them for USER_EMAIL_CACHE_TTL_MS, keyed
// by user id (an auth identity, not tenant data). A failed lookup (null) is
// not kept: the next read asks Auth again. The cache is for read and display
// paths only: a mutation that decides on an email (the invite duplicate
// check) asks Auth live, see `emails: "live"` below.
export const USER_EMAIL_CACHE_TTL_MS = 5 * 60_000;
export const USER_EMAIL_LOOKUP_CONCURRENCY = 10;

const userEmailCache = createTtlReadCache<string | null>({
	ttlMs: USER_EMAIL_CACHE_TTL_MS,
	maxEntries: 2_000,
	shouldCache: (email) => email !== null,
});

const lookupUserEmail = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<string | null> => {
	const response = await admin.auth.admin.getUserById(userId);

	if (response.error) {
		return null;
	}

	return response.data.user.email ?? userId;
};

export const resolveUserEmailById = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<string> => {
	const email = await memoizeInRequest(`user-email:${userId}`, () =>
		userEmailCache.get(userId, () => lookupUserEmail(admin, userId)),
	);
	return email ?? userId;
};

/** Uncached: the email Supabase Auth holds right now (user id on failure). */
const resolveLiveUserEmailById = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<string> => (await lookupUserEmail(admin, userId)) ?? userId;

/** Maps `items` with at most `limit` calls in flight; keeps the input order. */
const mapWithConcurrency = async <T, R>(
	items: readonly T[],
	limit: number,
	map: (item: T) => Promise<R>,
): Promise<R[]> => {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next;
			next += 1;
			results[index] = await map(items[index] as T);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, worker),
	);
	return results;
};

/** Resolves a display name for the inviter; falls back to email then userId. */
const resolveInviterName = async (
	admin: SupabaseClient<Database>,
	actorUserId: string,
): Promise<string> => {
	const response = await admin.auth.admin.getUserById(actorUserId);
	if (response.error) {
		return actorUserId;
	}
	const user = response.data.user;
	return (
		(user.user_metadata?.full_name as string | undefined) ??
		(user.user_metadata?.name as string | undefined) ??
		user.email ??
		actorUserId
	);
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
	options: {
		/**
		 * "cached" (default) for read and display paths. "live" bypasses the
		 * email cache and the in-request memo, for checks that decide a write.
		 */
		readonly emails?: "cached" | "live";
	} = {},
): Promise<readonly WorkspaceMemberSummary[]> => {
	const resolveEmail =
		options.emails === "live" ? resolveLiveUserEmailById : resolveUserEmailById;
	// biome-ignore lint/suspicious/noExplicitAny: first_name/last_name columns added via migration; generated types lag
	const result = await (admin as any)
		.from("workspace_members")
		.select("user_id, role, created_at, first_name, last_name")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });

	const rows = expectData(result.data, result.error, "list workspace members");
	// One Auth admin call per member on a cold cache: bounded, not all at once.
	const emails = await mapWithConcurrency(
		rows,
		USER_EMAIL_LOOKUP_CONCURRENCY,
		// biome-ignore lint/suspicious/noExplicitAny: row shape includes optional columns not yet in generated types
		(row: any) => resolveEmail(admin, row.user_id),
	);
	// biome-ignore lint/suspicious/noExplicitAny: row shape includes optional columns not yet in generated types
	return rows.map((row: any, index: number) => {
		const email = emails[index] as string;
		const firstName =
			typeof row.first_name === "string" ? row.first_name.trim() : "";
		const lastName =
			typeof row.last_name === "string" ? row.last_name.trim() : "";
		const displayName =
			[firstName, lastName].filter(Boolean).join(" ") || email;
		return {
			userId: row.user_id,
			email,
			role: row.role as WorkspaceMemberRole,
			joinedAt: row.created_at,
			firstName,
			lastName,
			displayName,
		};
	});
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
	emailProviderId:
		((row as Record<string, unknown>).email_provider_id as
			| string
			| undefined) ?? undefined,
	emailStatus:
		((row as Record<string, unknown>)
			.email_status as WorkspaceInviteSummary["emailStatus"]) ?? undefined,
	emailError:
		((row as Record<string, unknown>).email_last_error as string | undefined) ??
		undefined,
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

/**
 * `workspaceId` must already be resolved: every caller passes the id of a
 * workspaces row it has just read (the settings overview and the member and
 * invite mutations below), so this does not read the row a second time.
 */
export const getWorkspaceAccessSettingsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const [members, invites] = await Promise.all([
		listWorkspaceMembersInSupabase(admin, workspaceId),
		listWorkspaceInvitesInSupabase(admin, workspaceId),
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
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const email = normalizeEmail(input.email);
	// Live emails: a member who just changed their Auth email must not block
	// an invite to the old address, nor let the new one through as a duplicate.
	const existingMembers = await listWorkspaceMembersInSupabase(
		admin,
		workspace.id,
		{ emails: "live" },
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

	// Send placeholder invite email (BORD-275 / BORD-293)
	const inviteUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/invite/${existing.data?.id ?? "pending"}`;
	// Re-fetch to get the actual invite ID for new inserts
	const newInviteResult = await admin
		.from("workspace_invites")
		.select("id")
		.eq("workspace_id", workspace.id)
		.eq("email", email)
		.eq("status", "pending")
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	const inviteIdForUrl = newInviteResult?.data?.id ?? existing.data?.id;
	const finalInviteUrl = inviteIdForUrl
		? `${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/invite/${inviteIdForUrl}`
		: inviteUrl;

	// Send workspace invite email
	const inviterName = await resolveInviterName(admin, input.actorUserId);
	const emailResult = await sendInviteEmail({
		to: email,
		workspaceName: workspace.name,
		inviterName,
		inviteUrl: finalInviteUrl,
	} satisfies SendInviteEmailInput);

	// Persist the send result so the UI can surface delivery status immediately.
	const emailPersistPayload =
		"id" in emailResult
			? {
					email_provider_id: emailResult.id,
					email_status: "queued" as const,
					email_sent_at: nowIso(),
					email_last_error: null as null,
				}
			: {
					email_provider_id: null as null,
					email_status: "send_failed" as const,
					email_sent_at: null as null,
					email_last_error: emailResult.error,
				};

	const targetInviteId = inviteIdForUrl;
	if (targetInviteId) {
		// biome-ignore lint/suspicious/noExplicitAny: new columns added by migration, types not yet regenerated
		const updateEmail = await (admin as any)
			.from("workspace_invites")
			.update(emailPersistPayload)
			.eq("id", targetInviteId);
		if (updateEmail.error) {
			console.warn(
				"[createWorkspaceInvite] failed to persist email status:",
				updateEmail.error.message,
			);
		}
	}

	if ("error" in emailResult) {
		console.warn(
			"[sendInviteEmail] Failed to send invite email:",
			emailResult.error,
		);
	}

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
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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
		readonly metadata?: Record<string, unknown> | null;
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

	await applyWorkspaceMemberProfileFromMetadata(admin, {
		metadata: input.metadata,
		userId: input.userId,
		workspaceId: input.workspaceId,
	});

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

// ─── BORD-275: Invite-by-token + resend ───

export interface InviteWithWorkspace {
	readonly id: string;
	readonly email: string;
	readonly role: WorkspaceMemberRole;
	readonly status: WorkspaceInviteStatus;
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly expiresAt: string | null;
	readonly createdAt: string;
}

/**
 * Look up a pending invite by its ID (used as the token).
 * Returns the invite with workspace name, or null if not found / not pending.
 */
export const getWorkspaceInviteByToken = async (
	admin: SupabaseClient<Database>,
	token: string,
): Promise<InviteWithWorkspace | null> => {
	const inviteResult = await admin
		.from("workspace_invites")
		.select("id, email, role, status, workspace_id, expires_at, created_at")
		.eq("id", token)
		.maybeSingle();

	if (inviteResult.error) {
		throw new Error(`get invite by token: ${inviteResult.error.message}`);
	}

	const invite = inviteResult.data;
	if (!invite || invite.status !== "pending") {
		return null;
	}

	// Check expiry
	if (invite.expires_at && Date.parse(invite.expires_at) < Date.now()) {
		await admin
			.from("workspace_invites")
			.update({ status: "expired", updated_at: nowIso() })
			.eq("id", invite.id);
		return null;
	}

	// Resolve workspace name
	const workspaceResult = await admin
		.from("workspaces")
		.select("name")
		.eq("id", invite.workspace_id)
		.maybeSingle();

	const workspaceName = workspaceResult.data?.name ?? "Workspace";

	return {
		id: invite.id,
		email: invite.email,
		role: invite.role as WorkspaceMemberRole,
		status: invite.status as WorkspaceInviteStatus,
		workspaceId: invite.workspace_id,
		workspaceName,
		expiresAt: invite.expires_at,
		createdAt: invite.created_at,
	};
};

/**
 * Accept a workspace invite by token (invite ID).
 * Creates a membership row and marks the invite as accepted.
 * Returns the accepted role, or null if the invite was invalid.
 */
export const acceptWorkspaceInviteByToken = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly token: string;
		readonly userId: string;
		readonly email: string;
		readonly metadata?: Record<string, unknown> | null;
	},
): Promise<WorkspaceMemberRole | null> => {
	// Fetch the invite by ID (token)
	const inviteResult = await admin
		.from("workspace_invites")
		.select("*")
		.eq("id", input.token)
		.maybeSingle();

	if (inviteResult.error) {
		throw new Error(`fetch invite by token: ${inviteResult.error.message}`);
	}

	const invite = inviteResult.data;
	if (!invite || invite.status !== "pending") {
		return null;
	}

	// Verify email matches
	if (normalizeEmail(invite.email) !== normalizeEmail(input.email)) {
		throw new Error("invite_email_mismatch");
	}

	// Check expiry
	if (invite.expires_at && Date.parse(invite.expires_at) < Date.now()) {
		await admin
			.from("workspace_invites")
			.update({ status: "expired", updated_at: nowIso() })
			.eq("id", invite.id);
		return null;
	}

	// Check if already a member
	const existingMember = await admin
		.from("workspace_members")
		.select("role")
		.eq("workspace_id", invite.workspace_id)
		.eq("user_id", input.userId)
		.maybeSingle();

	if (existingMember.error) {
		throw new Error(
			`check existing membership: ${existingMember.error.message}`,
		);
	}

	if (existingMember.data) {
		// Already a member — mark invite as accepted if still pending
		await admin
			.from("workspace_invites")
			.update({
				status: "accepted",
				accepted_by_user_id: input.userId,
				accepted_at: nowIso(),
				updated_at: nowIso(),
			})
			.eq("id", invite.id);

		await applyWorkspaceMemberProfileFromMetadata(admin, {
			metadata: input.metadata,
			userId: input.userId,
			workspaceId: invite.workspace_id,
		});

		return existingMember.data.role as WorkspaceMemberRole;
	}

	// Accept the invite via RPC (same as the email-based flow)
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

	await applyWorkspaceMemberProfileFromMetadata(admin, {
		metadata: input.metadata,
		userId: input.userId,
		workspaceId: invite.workspace_id,
	});

	await insertAuditLog(admin, {
		workspaceId: invite.workspace_id,
		actorType: "operator",
		action: "workspace.invite.accepted",
		entityType: "workspace_invite",
		entityId: invite.id,
		summary: `Accepted workspace invite for ${invite.email} via token.`,
	});

	return acceptedRole;
};

/**
 * Resend a pending workspace invite — resets the expiry and sends the
 * placeholder email again.
 */
export const resendWorkspaceInviteInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly inviteId: string;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;

	// Verify invite exists and is pending
	const inviteResult = await admin
		.from("workspace_invites")
		.select("id, email, role, status")
		.eq("workspace_id", workspace.id)
		.eq("id", input.inviteId)
		.maybeSingle();

	if (inviteResult.error) {
		throw new Error(`fetch invite for resend: ${inviteResult.error.message}`);
	}

	if (!inviteResult.data || inviteResult.data.status !== "pending") {
		throw new Error("invite_not_pending");
	}

	// Reset expiry to 14 days from now
	const newExpiresAt = addHours(nowIso(), 24 * 14);
	const updateResult = await admin
		.from("workspace_invites")
		.update({
			expires_at: newExpiresAt,
			updated_at: nowIso(),
		})
		.eq("id", inviteResult.data.id);

	if (updateResult.error) {
		throw new Error(`reset invite expiry: ${updateResult.error.message}`);
	}

	// Send invite email via real @repo/email implementation
	const inviteUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/invite/${inviteResult.data.id}`;
	const resendInviterName = await resolveInviterName(admin, input.actorUserId);
	const resendEmailResult = await sendInviteEmail({
		to: inviteResult.data.email,
		workspaceName: workspace.name,
		inviterName: resendInviterName,
		inviteUrl,
	} satisfies SendInviteEmailInput);

	// Persist the resend result.
	const resendEmailPersistPayload =
		"id" in resendEmailResult
			? {
					email_provider_id: resendEmailResult.id,
					email_status: "queued" as const,
					email_sent_at: nowIso(),
					email_last_error: null as null,
				}
			: {
					email_provider_id: null as null,
					email_status: "send_failed" as const,
					email_sent_at: null as null,
					email_last_error: resendEmailResult.error,
				};

	// biome-ignore lint/suspicious/noExplicitAny: new columns added by migration, types not yet regenerated
	const resendPersistUpdate = await (admin as any)
		.from("workspace_invites")
		.update(resendEmailPersistPayload)
		.eq("id", inviteResult.data.id);
	if (resendPersistUpdate.error) {
		console.warn(
			"[resendWorkspaceInvite] failed to persist email status:",
			resendPersistUpdate.error.message,
		);
	}

	if ("error" in resendEmailResult) {
		console.warn(
			"[sendInviteEmail] Failed to resend invite email:",
			resendEmailResult.error,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.invite.resent",
		entityType: "workspace_invite",
		entityId: input.inviteId,
		summary: `Resent invite to ${inviteResult.data.email}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};
