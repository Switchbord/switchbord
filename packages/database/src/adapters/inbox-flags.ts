import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

export const INBOX_FLAG_COLORS = [
	"amber",
	"rose",
	"violet",
	"sky",
	"emerald",
] as const;

export type InboxFlagColor = (typeof INBOX_FLAG_COLORS)[number];
export type InboxFlagBehavior = "send_to_top";

export interface InboxFlagRule {
	readonly id: string;
	readonly workspaceId: string;
	readonly matchText: string;
	readonly color: InboxFlagColor;
	readonly behavior: InboxFlagBehavior;
	readonly isActive: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface ActiveConversationFlag {
	readonly id: string;
	readonly conversationId: string;
	readonly ruleId: string;
	readonly matchText: string;
	readonly color: InboxFlagColor;
	readonly behavior: InboxFlagBehavior;
	readonly activatedAt: string;
}

type InboxFlagRuleRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly match_text: string;
	readonly color: InboxFlagColor;
	readonly behavior: InboxFlagBehavior;
	readonly is_active: boolean;
	readonly created_at: string;
	readonly updated_at: string;
};

const mapRule = (row: InboxFlagRuleRow): InboxFlagRule => ({
	id: row.id,
	workspaceId: row.workspace_id,
	matchText: row.match_text,
	color: row.color,
	behavior: row.behavior,
	isActive: row.is_active,
	createdAt: row.created_at,
	updatedAt: row.updated_at,
});

export const listInboxFlagRules = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<InboxFlagRule[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated types intentionally lag migration.
	const result = await (admin as any)
		.from("inbox_flag_rules")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });
	if (result.error)
		throw new Error(`list inbox flag rules: ${result.error.message}`);
	return ((result.data as InboxFlagRuleRow[] | null) ?? []).map(mapRule);
};

export const createInboxFlagRule = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly matchText: string;
		readonly color: InboxFlagColor;
	},
): Promise<InboxFlagRule> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated types intentionally lag migration.
	const result = await (admin as any)
		.from("inbox_flag_rules")
		.insert({
			workspace_id: input.workspaceId,
			match_text: input.matchText,
			color: input.color,
			behavior: "send_to_top",
		})
		.select("*")
		.single();
	if (result.error || !result.data) {
		throw new Error(
			`create inbox flag rule: ${result.error?.message ?? "missing row"}`,
		);
	}
	return mapRule(result.data as InboxFlagRuleRow);
};

export const updateInboxFlagRule = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly ruleId: string;
		readonly matchText?: string;
		readonly color?: InboxFlagColor;
		readonly isActive?: boolean;
	},
): Promise<InboxFlagRule> => {
	const update: Record<string, unknown> = {
		updated_at: new Date().toISOString(),
	};
	if (input.matchText !== undefined) update.match_text = input.matchText;
	if (input.color !== undefined) update.color = input.color;
	if (input.isActive !== undefined) update.is_active = input.isActive;
	// biome-ignore lint/suspicious/noExplicitAny: generated types intentionally lag migration.
	const result = await (admin as any)
		.from("inbox_flag_rules")
		.update(update)
		.eq("id", input.ruleId)
		.eq("workspace_id", input.workspaceId)
		.select("*")
		.maybeSingle();
	if (result.error || !result.data) {
		throw new Error(
			`update inbox flag rule: ${result.error?.message ?? "not found"}`,
		);
	}
	return mapRule(result.data as InboxFlagRuleRow);
};

export const deleteInboxFlagRule = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly ruleId: string },
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated types intentionally lag migration.
	const result = await (admin as any)
		.from("inbox_flag_rules")
		.delete()
		.eq("id", input.ruleId)
		.eq("workspace_id", input.workspaceId);
	if (result.error)
		throw new Error(`delete inbox flag rule: ${result.error.message}`);
};

// conversation_flag_instances has two FKs to inbox_flag_rules: rule_id
// (conversation_flag_instances_rule_id_fkey) and the tenant-scoped
// (workspace_id, rule_id) (conversation_flag_instances_workspace_rule_fkey).
// An unhinted embed is ambiguous: PostgREST answers PGRST201 (HTTP 300) and no
// flag ever renders (BORD-1125). Name the tenant-scoped FK, and alias the
// embed so rows keep the `inbox_flag_rules` key read below.
const ACTIVE_FLAG_INSTANCE_SELECT =
	"id, conversation_id, rule_id, activated_at, inbox_flag_rules:inbox_flag_rules!conversation_flag_instances_workspace_rule_fkey!inner(match_text, color, behavior)";

export const fetchActiveConversationFlags = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, ActiveConversationFlag[]>> => {
	const ids = [...new Set(conversationIds.filter(Boolean))];
	const flagsByConversation = new Map<string, ActiveConversationFlag[]>();
	if (ids.length === 0) return flagsByConversation;
	try {
		// biome-ignore lint/suspicious/noExplicitAny: generated types intentionally lag migration.
		const result = await (admin as any)
			.from("conversation_flag_instances")
			.select(ACTIVE_FLAG_INSTANCE_SELECT)
			.eq("workspace_id", workspaceId)
			.in("conversation_id", ids)
			.is("deactivated_at", null)
			.order("activated_at", { ascending: false });
		if (result.error) {
			// Additive migrations can lag a deployment; flags should never break inbox reads.
			console.warn(
				`[inbox-flags] active flag hydration: ${result.error.message}`,
			);
			return flagsByConversation;
		}
		for (const row of (result.data ?? []) as Array<{
			id: string;
			conversation_id: string;
			rule_id: string;
			activated_at: string;
			inbox_flag_rules: {
				match_text: string;
				color: InboxFlagColor;
				behavior: InboxFlagBehavior;
			} | null;
		}>) {
			if (!row.inbox_flag_rules) continue;
			const flag: ActiveConversationFlag = {
				id: row.id,
				conversationId: row.conversation_id,
				ruleId: row.rule_id,
				matchText: row.inbox_flag_rules.match_text,
				color: row.inbox_flag_rules.color,
				behavior: row.inbox_flag_rules.behavior,
				activatedAt: row.activated_at,
			};
			flagsByConversation.set(row.conversation_id, [
				...(flagsByConversation.get(row.conversation_id) ?? []),
				flag,
			]);
		}
	} catch (error) {
		// Keep deploy-before-migrate and lightweight adapter fakes fail-open.
		console.warn("[inbox-flags] active flag hydration unavailable", error);
	}
	return flagsByConversation;
};

export const unflagConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly userId: string;
	},
): Promise<number> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated types intentionally lag migration.
	const result = await (admin as any)
		.from("conversation_flag_instances")
		.update({
			deactivated_at: new Date().toISOString(),
			deactivated_by_user_id: input.userId,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.is("deactivated_at", null)
		.select("id");
	if (result.error)
		throw new Error(`unflag conversation: ${result.error.message}`);
	return Array.isArray(result.data) ? result.data.length : 0;
};
