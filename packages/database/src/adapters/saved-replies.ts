import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { expectData } from "./shared";

// ─── BORD-138: Saved replies — canned responses for quick insertion ───

export interface SavedReply {
	id: string;
	workspace_id: string;
	name: string;
	body: string;
	shortcut: string | null;
	created_by: string | null;
	created_at: string;
	updated_at: string | null;
}

const mapSavedReplyRow = (row: Record<string, unknown>): SavedReply => ({
	id: row.id as string,
	workspace_id: row.workspace_id as string,
	name: row.name as string,
	body: row.body as string,
	shortcut: (row.shortcut as string) ?? null,
	created_by: (row.created_by as string) ?? null,
	created_at: row.created_at as string,
	updated_at: (row.updated_at as string) ?? null,
});

const SELECT_COLS =
	"id, workspace_id, name, body, shortcut, created_by, created_at, updated_at";

/**
 * Lists all saved replies in a workspace, ordered by name.
 */
export const getSavedReplies = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<SavedReply[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("saved_replies")
		.select(SELECT_COLS)
		.eq("workspace_id", workspaceId)
		.order("name", { ascending: true });

	if (result.error) {
		throw new Error(`get saved replies: ${result.error.message}`);
	}

	const rows = (result.data ?? []) as Record<string, unknown>[];
	return rows.map(mapSavedReplyRow);
};

/**
 * Creates a new saved reply in a workspace.
 */
export const createSavedReply = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	name: string,
	body: string,
	shortcut?: string,
	createdBy?: string,
): Promise<SavedReply> => {
	const insert: Record<string, unknown> = {
		workspace_id: workspaceId,
		name,
		body,
	};
	if (shortcut && shortcut.trim().length > 0) {
		insert.shortcut = shortcut.trim();
	}
	if (createdBy) {
		insert.created_by = createdBy;
	}

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const insertResult = await (admin as any)
		.from("saved_replies")
		.insert(insert)
		.select(SELECT_COLS)
		.single();

	const row = expectData(
		insertResult.data as Record<string, unknown> | null,
		insertResult.error,
		"create saved reply",
	);

	return mapSavedReplyRow(row);
};

/**
 * Updates a saved reply in a workspace.
 */
export const updateSavedReply = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	replyId: string,
	updates: {
		name?: string;
		body?: string;
		shortcut?: string | null;
	},
): Promise<SavedReply> => {
	const patch: Record<string, unknown> = {
		...updates,
		updated_at: new Date().toISOString(),
	};

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const updateResult = await (admin as any)
		.from("saved_replies")
		.update(patch)
		.eq("id", replyId)
		.eq("workspace_id", workspaceId)
		.select(SELECT_COLS)
		.single();

	const row = expectData(
		updateResult.data as Record<string, unknown> | null,
		updateResult.error,
		"update saved reply",
	);

	return mapSavedReplyRow(row);
};

/**
 * Deletes a saved reply from a workspace.
 */
export const deleteSavedReply = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	replyId: string,
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("saved_replies")
		.delete()
		.eq("id", replyId)
		.eq("workspace_id", workspaceId);

	if (result.error) {
		throw new Error(`delete saved reply: ${result.error.message}`);
	}
};

/**
 * Searches saved replies by name, body, or shortcut.
 * Uses case-insensitive ILIKE matching.
 */
export const searchSavedReplies = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	query: string,
): Promise<SavedReply[]> => {
	const pattern = `%${query}%`;
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("saved_replies")
		.select(SELECT_COLS)
		.eq("workspace_id", workspaceId)
		.or(`name.ilike.${pattern},body.ilike.${pattern},shortcut.ilike.${pattern}`)
		.order("name", { ascending: true });

	if (result.error) {
		throw new Error(`search saved replies: ${result.error.message}`);
	}

	const rows = (result.data ?? []) as Record<string, unknown>[];
	return rows.map(mapSavedReplyRow);
};
