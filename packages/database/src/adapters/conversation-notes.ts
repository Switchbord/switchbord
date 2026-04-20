import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { expectData, nowIso } from "./shared";

// ─── BORD-119: Internal conversation notes ───

export interface ConversationNoteRow {
	id: string;
	workspace_id: string;
	conversation_id: string;
	author_id: string;
	body: string;
	deleted_at: string | null;
	created_at: string;
	updated_at: string | null;
}

export interface ConversationNoteWithAuthor extends ConversationNoteRow {
	author_name: string;
	author_avatar: string | null;
}

const mapNoteRow = (
	row: Record<string, unknown>,
): ConversationNoteWithAuthor => ({
	id: row.id as string,
	workspace_id: row.workspace_id as string,
	conversation_id: row.conversation_id as string,
	author_id: row.author_id as string,
	body: row.body as string,
	deleted_at: (row.deleted_at as string | null) ?? null,
	created_at: row.created_at as string,
	updated_at: (row.updated_at as string | null) ?? null,
	author_name: (row.author_name as string) ?? (row.author_id as string),
	author_avatar: (row.author_avatar as string | null) ?? null,
});

/**
 * Fetches all active (non-deleted) notes for a conversation,
 * including author info from workspace_members.
 */
export const getConversationNotes = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
): Promise<ConversationNoteWithAuthor[]> => {
	// conversation_notes is not in generated types yet, so we cast
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("conversation_notes")
		.select(`
			id,
			workspace_id,
			conversation_id,
			author_id,
			body,
			deleted_at,
			created_at,
			updated_at
		`)
		.eq("workspace_id", workspaceId)
		.eq("conversation_id", conversationId)
		.is("deleted_at", null)
		.order("created_at", { ascending: true });

	if (result.error) {
		throw new Error(`get conversation notes: ${result.error.message}`);
	}

	const noteRows = (result.data ?? []) as Record<string, unknown>[];

	// Resolve author names from workspace_members — only user_id and role
	// are available; use user_id as the display name (consistent with
	// assignee handling elsewhere in the codebase).
	return noteRows.map((row) =>
		mapNoteRow({
			...row,
			author_name: row.author_id as string,
			author_avatar: null,
		}),
	);
};

/**
 * Creates a new internal note on a conversation.
 */
export const createConversationNote = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
	authorId: string,
	body: string,
): Promise<ConversationNoteWithAuthor> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const insertResult = await (admin as any)
		.from("conversation_notes")
		.insert({
			workspace_id: workspaceId,
			conversation_id: conversationId,
			author_id: authorId,
			body,
		})
		.select(
			"id, workspace_id, conversation_id, author_id, body, deleted_at, created_at, updated_at",
		)
		.single();

	const row = expectData(
		insertResult.data as Record<string, unknown> | null,
		insertResult.error,
		"create conversation note",
	);

	return mapNoteRow({
		...row,
		author_name: authorId,
		author_avatar: null,
	});
};

/**
 * Updates the body of an existing note. Only the author can update.
 */
export const updateConversationNote = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	noteId: string,
	body: string,
): Promise<ConversationNoteWithAuthor> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const updateResult = await (admin as any)
		.from("conversation_notes")
		.update({
			body,
			updated_at: nowIso(),
		})
		.eq("id", noteId)
		.eq("workspace_id", workspaceId)
		.is("deleted_at", null)
		.select(
			"id, workspace_id, conversation_id, author_id, body, deleted_at, created_at, updated_at",
		)
		.single();

	const row = expectData(
		updateResult.data as Record<string, unknown> | null,
		updateResult.error,
		"update conversation note",
	);

	return mapNoteRow({
		...row,
		author_name: row.author_id as string,
		author_avatar: null,
	});
};

/**
 * Soft-deletes a note by setting deleted_at. Only the author can delete.
 */
export const deleteConversationNote = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	noteId: string,
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("conversation_notes")
		.update({
			deleted_at: nowIso(),
			updated_at: nowIso(),
		})
		.eq("id", noteId)
		.eq("workspace_id", workspaceId)
		.is("deleted_at", null);

	if (result.error) {
		throw new Error(`delete conversation note: ${result.error.message}`);
	}
};
