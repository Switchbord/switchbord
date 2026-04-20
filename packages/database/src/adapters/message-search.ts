/**
 * BORD-116: Full-text message search adapter
 *
 * Provides searchMessages and searchConversations functions that use
 * PostgreSQL full-text search (tsvector + GIN index) on the messages table.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

// ─── Search result types ────────────────────────────────────────────────────

export interface MessageSearchResult {
	readonly id: string;
	readonly conversationId: string;
	readonly body: string;
	readonly senderType: string;
	readonly createdAt: string;
	readonly rank: number;
}

export interface ConversationSearchResult {
	readonly conversationId: string;
	readonly contactName: string;
	readonly lastMessageAt: string;
	readonly matchCount: number;
	readonly topMatch: string;
}

export interface SearchOptions {
	readonly limit?: number;
	readonly offset?: number;
	readonly conversationId?: string;
	readonly startDate?: string;
	readonly endDate?: string;
}

// ─── searchMessages ─────────────────────────────────────────────────────────

export const searchMessages = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	query: string,
	options?: SearchOptions,
): Promise<{ results: MessageSearchResult[]; total: number }> => {
	const limit = Math.min(options?.limit ?? 20, 100);
	const offset = options?.offset ?? 0;

	if (!query.trim()) {
		return { results: [], total: 0 };
	}

	// Use Supabase's textSearch for full-text search on the search_vector column
	const selectQuery = admin
		.from("messages")
		.select("id, conversation_id, body, direction, created_at", {
			count: "exact",
		})
		.eq("workspace_id", workspaceId)
		.textSearch("search_vector", query, {
			type: "plain",
			config: "english",
		});

	if (options?.conversationId) {
		selectQuery.eq("conversation_id", options.conversationId);
	}
	if (options?.startDate) {
		selectQuery.gte("created_at", options.startDate);
	}
	if (options?.endDate) {
		selectQuery.lte("created_at", options.endDate);
	}

	const { data, count, error } = await selectQuery
		.order("created_at", { ascending: false })
		.range(offset, offset + limit - 1);

	if (error) {
		throw new Error(`search messages: ${error.message}`);
	}

	const results: MessageSearchResult[] = (data ?? []).map((row) => ({
		id: row.id,
		conversationId: row.conversation_id,
		body: row.body,
		senderType: row.direction,
		createdAt: row.created_at,
		rank: 0, // textSearch doesn't return rank; placeholder
	}));

	return { results, total: count ?? 0 };
};

// ─── searchConversations ────────────────────────────────────────────────────

export const searchConversations = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	query: string,
	options?: SearchOptions,
): Promise<{ results: ConversationSearchResult[]; total: number }> => {
	const limit = Math.min(options?.limit ?? 20, 100);
	const offset = options?.offset ?? 0;

	if (!query.trim()) {
		return { results: [], total: 0 };
	}

	// Find all matching messages first
	const messageQuery = admin
		.from("messages")
		.select("id, conversation_id, body, created_at")
		.eq("workspace_id", workspaceId)
		.textSearch("search_vector", query, {
			type: "plain",
			config: "english",
		});

	if (options?.conversationId) {
		messageQuery.eq("conversation_id", options.conversationId);
	}
	if (options?.startDate) {
		messageQuery.gte("created_at", options.startDate);
	}
	if (options?.endDate) {
		messageQuery.lte("created_at", options.endDate);
	}

	const { data: messageData, error: messageError } = await messageQuery.order(
		"created_at",
		{ ascending: false },
	);

	if (messageError) {
		throw new Error(`search conversations: ${messageError.message}`);
	}

	// Group by conversation
	const conversationMap = new Map<
		string,
		{
			matchCount: number;
			topMatch: string;
			lastMessageAt: string;
		}
	>();

	for (const msg of messageData ?? []) {
		const existing = conversationMap.get(msg.conversation_id);
		if (existing) {
			existing.matchCount += 1;
		} else {
			conversationMap.set(msg.conversation_id, {
				matchCount: 1,
				topMatch: msg.body ?? "",
				lastMessageAt: msg.created_at,
			});
		}
	}

	const conversationIds = Array.from(conversationMap.keys());
	if (conversationIds.length === 0) {
		return { results: [], total: 0 };
	}

	// Fetch contact names for the conversations
	const conversationResult = await admin
		.from("conversations")
		.select("id, contact_id, last_message_at")
		.eq("workspace_id", workspaceId)
		.in("id", conversationIds);

	if (conversationResult.error) {
		throw new Error(
			`search conversations - fetch conversations: ${conversationResult.error.message}`,
		);
	}

	const contactIds = [
		...new Set(
			conversationResult.data.map((c) => c.contact_id).filter(Boolean),
		),
	];

	const contactResult =
		contactIds.length > 0
			? await admin
					.from("contacts")
					.select("id, name, phone_e164")
					.in("id", contactIds)
			: {
					data: [] as { id: string; name: string | null; phone_e164: string }[],
					error: null,
				};

	if (contactResult.error) {
		throw new Error(
			`search conversations - fetch contacts: ${contactResult.error.message}`,
		);
	}

	const contactNameMap = new Map<string, string>();
	for (const contact of contactResult.data ?? []) {
		contactNameMap.set(contact.id, contact.name ?? contact.phone_e164);
	}

	// Build results sorted by match count descending
	const results: ConversationSearchResult[] = conversationResult.data
		.map((conv) => {
			const match = conversationMap.get(conv.id);
			if (!match) return null;
			return {
				conversationId: conv.id,
				contactName: contactNameMap.get(conv.contact_id) ?? "Unknown",
				lastMessageAt: conv.last_message_at,
				matchCount: match.matchCount,
				topMatch: match.topMatch,
			};
		})
		.filter((r): r is ConversationSearchResult => r !== null)
		.sort((a, b) => b.matchCount - a.matchCount);

	const total = results.length;
	const paged = results.slice(offset, offset + limit);

	return { results: paged, total };
};
