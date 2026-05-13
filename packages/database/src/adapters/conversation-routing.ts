import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { nowIso } from "./shared";

// ─── BORD-134: Conversation routing — manual assign, reassign, unassign ───

export interface OperatorWithLoad {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly avatar: string | null;
	readonly role: string;
	readonly openConversationCount: number;
}

/**
 * Assigns a conversation to an operator by setting assignee_user_id.
 */
export const assignConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		conversationId: string;
		operatorId: string;
	},
): Promise<void> => {
	// Server authority: a cached browser roster must never be able to assign an
	// out-of-workspace user. Validate the target operator against the current
	// workspace membership before mutating either assignment table. The current
	// workspace_members schema has no status column, so row existence scoped by
	// workspace_id + user_id is the authoritative membership check.
	// biome-ignore lint/suspicious/noExplicitAny: profile columns are pending generated types
	const memberResult = await (admin as any)
		.from("workspace_members")
		.select("user_id")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.operatorId)
		.maybeSingle();
	if (memberResult.error) {
		throw new Error(
			`assign conversation ${input.conversationId}: ${memberResult.error.message}`,
		);
	}
	if (!memberResult.data) {
		throw new Error(
			`assign conversation ${input.conversationId}: operator_not_workspace_member`,
		);
	}

	// Keep the legacy single-assignee column populated for old call sites and
	// prove the conversation belongs to this workspace before inserting the
	// additive assignment row.
	const updateResult = await admin
		.from("conversations")
		.update({
			assignee_user_id: input.operatorId,
			updated_at: nowIso(),
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any)
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId)
		.select("id")
		.maybeSingle();
	if (updateResult.error) {
		throw new Error(
			`assign conversation ${input.conversationId}: ${updateResult.error.message}`,
		);
	}
	if (!updateResult.data) {
		throw new Error(`assign conversation ${input.conversationId}: not found`);
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees is pending generated types
	const insertResult = await (admin as any)
		.from("conversation_assignees")
		.upsert(
			{
				workspace_id: input.workspaceId,
				conversation_id: input.conversationId,
				user_id: input.operatorId,
				assigned_at: nowIso(),
			},
			{ onConflict: "conversation_id,user_id" },
		);

	if (insertResult.error) {
		throw new Error(
			`assign conversation ${input.conversationId}: ${insertResult.error.message}`,
		);
	}
};

/**
 * Removes assignment from a conversation by clearing assignee_user_id.
 */
export const unassignConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		conversationId: string;
	},
): Promise<void> => {
	const updateResult = await admin
		.from("conversations")
		.update({
			assignee_user_id: null,
			updated_at: nowIso(),
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any)
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId)
		.select("id")
		.maybeSingle();
	if (updateResult.error) {
		throw new Error(
			`unassign conversation ${input.conversationId}: ${updateResult.error.message}`,
		);
	}
	if (!updateResult.data) {
		throw new Error(`unassign conversation ${input.conversationId}: not found`);
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees is pending generated types
	const deleteResult = await (admin as any)
		.from("conversation_assignees")
		.delete()
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId);

	if (deleteResult.error) {
		throw new Error(
			`unassign conversation ${input.conversationId}: ${deleteResult.error.message}`,
		);
	}
};

/**
 * Removes a single operator from a conversation's additive assignee set while
 * preserving the legacy assignee_user_id compatibility column.
 */
export const removeConversationAssignee = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		conversationId: string;
		operatorId: string;
	},
): Promise<void> => {
	const conversationResult = await admin
		.from("conversations")
		.select("id, assignee_user_id")
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (conversationResult.error) {
		throw new Error(
			`remove assignee conversation ${input.conversationId}: ${conversationResult.error.message}`,
		);
	}
	if (!conversationResult.data) {
		throw new Error(
			`remove assignee conversation ${input.conversationId}: not found`,
		);
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees is pending generated types
	const deleteResult = await (admin as any)
		.from("conversation_assignees")
		.delete()
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("user_id", input.operatorId);
	if (deleteResult.error) {
		throw new Error(
			`remove assignee conversation ${input.conversationId}: ${deleteResult.error.message}`,
		);
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees is pending generated types
	const remainingResult = await (admin as any)
		.from("conversation_assignees")
		.select("user_id, assigned_at")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.order("assigned_at", { ascending: false });
	if (remainingResult.error) {
		throw new Error(
			`remove assignee conversation ${input.conversationId}: ${remainingResult.error.message}`,
		);
	}

	const remainingAssigneeIds = (remainingResult.data ?? [])
		.map((row: { user_id?: unknown }) =>
			typeof row.user_id === "string" ? row.user_id : null,
		)
		.filter(
			(userId: string | null): userId is string =>
				typeof userId === "string" && userId.length > 0,
		);

	const currentLegacyAssignee =
		typeof conversationResult.data.assignee_user_id === "string"
			? conversationResult.data.assignee_user_id
			: null;
	const nextLegacyAssignee = remainingAssigneeIds.includes(
		currentLegacyAssignee ?? "",
	)
		? currentLegacyAssignee
		: (remainingAssigneeIds[0] ?? null);

	if (nextLegacyAssignee === currentLegacyAssignee) {
		return;
	}

	const updateResult = await admin
		.from("conversations")
		.update({
			assignee_user_id: nextLegacyAssignee,
			updated_at: nowIso(),
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any)
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId)
		.select("id")
		.maybeSingle();
	if (updateResult.error) {
		throw new Error(
			`remove assignee conversation ${input.conversationId}: ${updateResult.error.message}`,
		);
	}
	if (!updateResult.data) {
		throw new Error(
			`remove assignee conversation ${input.conversationId}: not found`,
		);
	}
};

/**
 * Lists all operators (workspace members) in a workspace with their current
 * open conversation load (count of conversations where they are the assignee
 * and the status is not resolved/closed).
 */
export const getWorkspaceOperators = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<OperatorWithLoad[]> => {
	// Fetch workspace members
	// biome-ignore lint/suspicious/noExplicitAny: profile columns are pending generated types
	const membersResult = await (admin as any)
		.from("workspace_members")
		.select("user_id, role, first_name, last_name, avatar_url")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });

	if (membersResult.error) {
		throw new Error(`list workspace operators: ${membersResult.error.message}`);
	}

	const members = (membersResult.data ?? []) as Array<{
		user_id: string;
		role: string;
		first_name?: string | null;
		last_name?: string | null;
		avatar_url?: string | null;
	}>;
	if (members.length === 0) {
		return [];
	}

	const memberIds = members.map((m) => m.user_id);

	// Count open conversations per assignee.
	const conversationsResult = await admin
		.from("conversations")
		.select("assignee_user_id")
		.eq("workspace_id", workspaceId)
		.in("status", ["open", "waiting"])
		.is("archived_at", null)
		.in("assignee_user_id", memberIds);

	if (conversationsResult.error) {
		throw new Error(
			`count operator conversations: ${conversationsResult.error.message}`,
		);
	}

	const conversationRows = (conversationsResult.data ?? []) as Record<
		string,
		unknown
	>[];
	const loadByOperator = new Map<string, number>();
	for (const row of conversationRows) {
		const opId = row.assignee_user_id as string;
		loadByOperator.set(opId, (loadByOperator.get(opId) ?? 0) + 1);
	}

	return members.map((member) => {
		const loose = member as unknown as {
			first_name?: string | null;
			last_name?: string | null;
			avatar_url?: string | null;
		};
		const displayName =
			[loose.first_name, loose.last_name]
				.map((part) => part?.trim())
				.filter(Boolean)
				.join(" ") || member.user_id;
		return {
			id: member.user_id,
			name: displayName,
			email: member.user_id,
			avatar: loose.avatar_url ?? null,
			role: member.role,
			openConversationCount: loadByOperator.get(member.user_id) ?? 0,
		};
	});
};

/**
 * Auto-assigns a conversation to an operator only when it has no current
 * assignee.  Uses a conditional UPDATE (WHERE assignee_user_id IS NULL) so the
 * write is race-safe: if two operators reply simultaneously, only the first one
 * wins ownership and the second becomes a no-op.
 *
 * Returns true if the assignment was made, false if the conversation already
 * had an assignee (or was not found).
 */
export const autoAssignConversationIfUnassigned = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		conversationId: string;
		operatorId: string;
	},
): Promise<boolean> => {
	// Server authority: same membership gate as assignConversation. A buggy or
	// compromised caller (e.g. a downstream worker passing a stale operator id)
	// must never be able to auto-assign an out-of-workspace user.
	// biome-ignore lint/suspicious/noExplicitAny: profile columns are pending generated types
	const memberResult = await (admin as any)
		.from("workspace_members")
		.select("user_id")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.operatorId)
		.maybeSingle();
	if (memberResult.error) {
		throw new Error(
			`auto-assign conversation ${input.conversationId}: ${memberResult.error.message}`,
		);
	}
	if (!memberResult.data) {
		throw new Error(
			`auto-assign conversation ${input.conversationId}: operator_not_workspace_member`,
		);
	}

	// Only update when assignee_user_id is still null.
	const updateResult = await admin
		.from("conversations")
		.update({
			assignee_user_id: input.operatorId,
			updated_at: nowIso(),
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any)
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId)
		.is("assignee_user_id", null)
		.select("id")
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(
			`auto-assign conversation ${input.conversationId}: ${updateResult.error.message}`,
		);
	}

	// No row returned → already assigned or not found; nothing to do.
	if (!updateResult.data) {
		return false;
	}

	// Mirror into the additive conversation_assignees join table.
	// Note: this is a two-step write (UPDATE + upsert) without a wrapping
	// transaction — the same pattern used by assignConversation() from PR #795.
	// conversations.assignee_user_id is the authoritative column; the join table
	// is additive/secondary.  If the upsert fails, the primary assignment already
	// committed, so the inconsistency is observable via logs rather than silent.
	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees is pending generated types
	const insertResult = await (admin as any)
		.from("conversation_assignees")
		.upsert(
			{
				workspace_id: input.workspaceId,
				conversation_id: input.conversationId,
				user_id: input.operatorId,
				assigned_at: nowIso(),
			},
			{ onConflict: "conversation_id,user_id" },
		);

	if (insertResult.error) {
		throw new Error(
			`auto-assign conversation_assignees ${input.conversationId}: ${insertResult.error.message}`,
		);
	}

	return true;
};

/**
 * Returns the count of open (non-resolved) conversations assigned to a
 * specific operator in the workspace.
 */
export const getOperatorWorkload = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		operatorId: string;
	},
): Promise<number> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("conversations")
		.select("id", { count: "exact", head: true })
		.eq("workspace_id", input.workspaceId)
		.eq("assignee_user_id", input.operatorId)
		.in("status", ["open", "waiting"])
		.is("archived_at", null);

	if (result.error) {
		throw new Error(`get operator workload: ${result.error.message}`);
	}

	return result.count ?? 0;
};
