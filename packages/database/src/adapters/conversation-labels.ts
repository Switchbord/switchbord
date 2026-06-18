import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { expectData } from "./shared";

// ─── BORD-135: Conversation labels — custom tags for organization ───

export interface ConversationLabel {
	id: string;
	workspace_id: string;
	name: string;
	color: string;
	created_at: string;
	/**
	 * Label provenance:
	 * - "user": created by an operator via the label picker.
	 * - "system": auto-created by automation (CTWA attribution, campaign
	 *   `tag_conversation` route actions). Hidden from the /inbox filter pane
	 *   but still rendered as a badge on conversations it is attached to.
	 */
	source: "user" | "system";
}

const normalizeLabelSource = (value: unknown): "user" | "system" =>
	value === "system" ? "system" : "user";

const mapLabelRow = (row: Record<string, unknown>): ConversationLabel => ({
	id: row.id as string,
	workspace_id: row.workspace_id as string,
	name: row.name as string,
	color: row.color as string,
	created_at: row.created_at as string,
	source: normalizeLabelSource(row.source),
});

/**
 * Lists all labels defined in a workspace.
 */
export const getWorkspaceLabels = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<ConversationLabel[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("conversation_labels")
		.select("id, workspace_id, name, color, created_at, source")
		.eq("workspace_id", workspaceId)
		.order("name", { ascending: true });

	if (result.error) {
		throw new Error(`get workspace labels: ${result.error.message}`);
	}

	const rows = (result.data ?? []) as Record<string, unknown>[];
	return rows.map(mapLabelRow);
};

/**
 * Creates a new label in a workspace.
 *
 * @param source Provenance of the label. Defaults to "user" (operator-created
 *   via the label picker). Automation paths pass "system" so the label is kept
 *   out of the /inbox filter pane.
 */
export const createLabel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	name: string,
	color: string,
	source: "user" | "system" = "user",
): Promise<ConversationLabel> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const insertResult = await (admin as any)
		.from("conversation_labels")
		.insert({
			workspace_id: workspaceId,
			name,
			color,
			source,
		})
		.select("id, workspace_id, name, color, created_at, source")
		.single();

	const row = expectData(
		insertResult.data as Record<string, unknown> | null,
		insertResult.error,
		"create label",
	);

	return mapLabelRow(row);
};

/**
 * Get-or-create a label by name. Used by automation (CTWA attribution, review
 * requests, campaign routes), so newly created labels default to source
 * "system" and are hidden from the /inbox filter pane.
 */
export const getOrCreateConversationLabel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	name: string,
	color: string,
	source: "user" | "system" = "system",
): Promise<ConversationLabel> => {
	const normalizedName = name.trim();
	if (!normalizedName) {
		throw new Error("label name required");
	}
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const existingResult = await (admin as any)
		.from("conversation_labels")
		.select("id, workspace_id, name, color, created_at, source")
		.eq("workspace_id", workspaceId)
		.eq("name", normalizedName)
		.maybeSingle();
	if (existingResult.error) {
		throw new Error(`get label: ${existingResult.error.message}`);
	}
	if (existingResult.data) {
		return mapLabelRow(existingResult.data as Record<string, unknown>);
	}
	try {
		return await createLabel(admin, workspaceId, normalizedName, color, source);
	} catch (error) {
		// Race-safe fallback: another worker may have created the fixed label.
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const racedResult = await (admin as any)
			.from("conversation_labels")
			.select("id, workspace_id, name, color, created_at, source")
			.eq("workspace_id", workspaceId)
			.eq("name", normalizedName)
			.maybeSingle();
		if (!racedResult.error && racedResult.data) {
			return mapLabelRow(racedResult.data as Record<string, unknown>);
		}
		throw error;
	}
};

/**
 * Deletes a label from a workspace. Cascade will remove label links.
 */
export const deleteLabel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	labelId: string,
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("conversation_labels")
		.delete()
		.eq("id", labelId)
		.eq("workspace_id", workspaceId);

	if (result.error) {
		throw new Error(`delete label: ${result.error.message}`);
	}
};

/**
 * Tags a conversation with a label.
 */
export const addLabelToConversation = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
	labelId: string,
): Promise<void> => {
	// Verify both conversation and label belong to the workspace
	const [convResult, labelResult] = await Promise.all([
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		(admin as any)
			.from("conversations")
			.select("id")
			.eq("id", conversationId)
			.eq("workspace_id", workspaceId)
			.single(),
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		(admin as any)
			.from("conversation_labels")
			.select("id")
			.eq("id", labelId)
			.eq("workspace_id", workspaceId)
			.single(),
	]);

	if (convResult.error || !convResult.data) {
		throw new Error("conversation not found in workspace");
	}
	if (labelResult.error || !labelResult.data) {
		throw new Error("label not found in workspace");
	}

	// Use upsert with ignoreDuplicates so a repeat assignment is a no-op at the
	// DB level (ON CONFLICT DO NOTHING) instead of raising a unique-violation
	// the app then has to swallow. This keeps Postgres logs clean during the
	// natural "click label twice / two tabs / retry" cases.
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any).from("conversation_label_links").upsert(
		{
			conversation_id: conversationId,
			label_id: labelId,
		},
		{
			onConflict: "conversation_id,label_id",
			ignoreDuplicates: true,
		},
	);

	if (result.error) {
		throw new Error(`add label to conversation: ${result.error.message}`);
	}
};

/**
 * Removes a label from a conversation.
 */
export const removeLabelFromConversation = async (
	admin: SupabaseClient<Database>,
	_workspaceId: string,
	conversationId: string,
	labelId: string,
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("conversation_label_links")
		.delete()
		.eq("conversation_id", conversationId)
		.eq("label_id", labelId);

	if (result.error) {
		throw new Error(`remove label from conversation: ${result.error.message}`);
	}
};

/**
 * Gets all labels attached to a conversation.
 */
export const getConversationLabels = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
): Promise<ConversationLabel[]> => {
	// First get the label_ids from the links table, then fetch label details
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const linksResult = await (admin as any)
		.from("conversation_label_links")
		.select("label_id")
		.eq("conversation_id", conversationId);

	if (linksResult.error) {
		throw new Error(
			`get conversation label links: ${linksResult.error.message}`,
		);
	}

	const links = (linksResult.data ?? []) as { label_id: string }[];
	if (links.length === 0) {
		return [];
	}

	const labelIds = links.map((l) => l.label_id);

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const labelsResult = await (admin as any)
		.from("conversation_labels")
		.select("id, workspace_id, name, color, created_at, source")
		.in("id", labelIds)
		.eq("workspace_id", workspaceId)
		.order("name", { ascending: true });

	if (labelsResult.error) {
		throw new Error(`get conversation labels: ${labelsResult.error.message}`);
	}

	const rows = (labelsResult.data ?? []) as Record<string, unknown>[];
	return rows.map(mapLabelRow);
};
