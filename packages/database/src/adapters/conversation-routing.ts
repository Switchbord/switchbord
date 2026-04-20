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
	const result = await admin
		.from("conversations")
		.update({
			assignee_user_id: input.operatorId,
			updated_at: nowIso(),
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any)
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId);

	if (result.error) {
		throw new Error(
			`assign conversation ${input.conversationId}: ${result.error.message}`,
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
	const result = await admin
		.from("conversations")
		.update({
			assignee_user_id: null,
			updated_at: nowIso(),
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any)
		.eq("id", input.conversationId)
		.eq("workspace_id", input.workspaceId);

	if (result.error) {
		throw new Error(
			`unassign conversation ${input.conversationId}: ${result.error.message}`,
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
	const membersResult = await admin
		.from("workspace_members")
		.select("user_id, role")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });

	if (membersResult.error) {
		throw new Error(`list workspace operators: ${membersResult.error.message}`);
	}

	const members = membersResult.data ?? [];
	if (members.length === 0) {
		return [];
	}

	const memberIds = members.map((m) => m.user_id);

	// Count open conversations per assignee
	// We consider "open" as conversations where status is not 'resolved'
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const conversationsResult = await (admin as any)
		.from("conversations")
		.select("assignee_user_id")
		.eq("workspace_id", workspaceId)
		.neq("status", "resolved")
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

	// Build operator list — workspace_members only has user_id and role;
	// we use user_id as the display name consistent with the codebase.
	return members.map((member) => ({
		id: member.user_id,
		name: member.user_id,
		email: member.user_id,
		avatar: null,
		role: member.role,
		openConversationCount: loadByOperator.get(member.user_id) ?? 0,
	}));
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
		.neq("status", "resolved");

	if (result.error) {
		throw new Error(`get operator workload: ${result.error.message}`);
	}

	return result.count ?? 0;
};
