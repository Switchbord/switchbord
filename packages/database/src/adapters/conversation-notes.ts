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
	author_name:
		(row.author_name as string | null | undefined) ?? (row.author_id as string),
	author_avatar: (row.author_avatar as string | null | undefined) ?? null,
});

const isUuidLike = (value: string) =>
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const buildAuthorDisplayName = (
	member: Record<string, unknown> | null | undefined,
) => {
	const firstName = String(member?.first_name ?? "").trim();
	const lastName = String(member?.last_name ?? "").trim();
	return [firstName, lastName].filter(Boolean).join(" ") || null;
};

const enrichNoteRowsWithAuthors = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	noteRows: readonly Record<string, unknown>[],
): Promise<ConversationNoteWithAuthor[]> => {
	const authorIds = [
		...new Set(
			noteRows
				.map((row) => row.author_id)
				.filter((value): value is string => typeof value === "string"),
		),
	];

	if (authorIds.length === 0) {
		return noteRows.map(mapNoteRow);
	}

	// workspace_members profile columns may lag generated types.
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const memberResult = await (admin as any)
		.from("workspace_members")
		.select("user_id, first_name, last_name, avatar_url")
		.eq("workspace_id", workspaceId)
		.in("user_id", authorIds);

	if (memberResult.error) {
		return noteRows.map(mapNoteRow);
	}

	const membersByUserId = new Map(
		((memberResult.data ?? []) as Record<string, unknown>[]).map((member) => [
			member.user_id as string,
			member,
		]),
	);

	return noteRows.map((row) => {
		const fallbackAuthorId = row.author_id as string;
		const member = membersByUserId.get(fallbackAuthorId);
		return mapNoteRow({
			...row,
			author_name:
				buildAuthorDisplayName(member) ??
				(isUuidLike(fallbackAuthorId) ? "Operator" : fallbackAuthorId),
			author_avatar: (member?.avatar_url as string | null | undefined) ?? null,
		});
	});
};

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

	return enrichNoteRowsWithAuthors(admin, workspaceId, noteRows);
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

	return (
		await enrichNoteRowsWithAuthors(admin, workspaceId, [row])
	)[0] as ConversationNoteWithAuthor;
};

/**
 * Narrows a note mutation beyond the workspace (BORD-1105). The notes route
 * passes both so an operator can only change their own notes on the
 * conversation in the URL.
 */
export interface ConversationNoteMutationScope {
	readonly conversationId?: string;
	readonly authorId?: string;
}

const applyNoteMutationScope = (
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	query: any,
	scope: ConversationNoteMutationScope,
) => {
	let scoped = query;
	if (scope.conversationId) {
		scoped = scoped.eq("conversation_id", scope.conversationId);
	}
	if (scope.authorId) {
		scoped = scoped.eq("author_id", scope.authorId);
	}
	return scoped;
};

/**
 * Updates the body of an existing, non-deleted note in the workspace.
 * Returns `null` when no note matches the workspace and scope (unknown id,
 * other workspace, other conversation, or not the author).
 */
export const updateConversationNote = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	noteId: string,
	body: string,
	scope: ConversationNoteMutationScope = {},
): Promise<ConversationNoteWithAuthor | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const query = (admin as any)
		.from("conversation_notes")
		.update({
			body,
			updated_at: nowIso(),
		})
		.eq("id", noteId)
		.eq("workspace_id", workspaceId)
		.is("deleted_at", null);

	const updateResult = await applyNoteMutationScope(query, scope)
		.select(
			"id, workspace_id, conversation_id, author_id, body, deleted_at, created_at, updated_at",
		)
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(`update conversation note: ${updateResult.error.message}`);
	}
	const row = updateResult.data as Record<string, unknown> | null;
	if (!row) {
		return null;
	}

	return (
		await enrichNoteRowsWithAuthors(admin, workspaceId, [row])
	)[0] as ConversationNoteWithAuthor;
};

/**
 * Soft-deletes a note by setting deleted_at. Returns `false` when no
 * non-deleted note matches the workspace and scope.
 */
export const deleteConversationNote = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	noteId: string,
	scope: ConversationNoteMutationScope = {},
): Promise<boolean> => {
	const deletedAt = nowIso();
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const query = (admin as any)
		.from("conversation_notes")
		.update({
			deleted_at: deletedAt,
			updated_at: deletedAt,
		})
		.eq("id", noteId)
		.eq("workspace_id", workspaceId)
		.is("deleted_at", null);

	const result = await applyNoteMutationScope(query, scope).select("id");

	if (result.error) {
		throw new Error(`delete conversation note: ${result.error.message}`);
	}
	return Array.isArray(result.data) && result.data.length > 0;
};
