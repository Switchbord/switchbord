/**
 * BORD-116: Full-text message search adapter
 *
 * Provides searchMessages and searchConversations functions that use
 * PostgreSQL full-text search (tsvector + GIN index) on the messages table.
 *
 * As of 0.14.10 (BORD-inbox-search-name-phone), `searchConversations` also
 * unions in matches against contacts.name and contacts.phone_e164 across the
 * whole workspace — see `searchConversationsByContact`.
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

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Strip every non-digit character from `value`. */
const digitsOnly = (value: string): string => value.replace(/\D+/g, "");

/**
 * Treat a query as "phoneish" when it contains at least 4 digits and digits
 * make up >= 50% of the trimmed length. This catches things like
 * "+1 (555) 123-4567" but won't false-positive on "alice 4".
 */
export const isPhoneishQuery = (query: string): boolean => {
	const trimmed = query.trim();
	if (!trimmed) return false;
	const digits = digitsOnly(trimmed);
	if (digits.length < 4) return false;
	return digits.length / trimmed.length >= 0.5;
};

/** Escape `%` and `_` so user input cannot widen an ILIKE query. */
const escapeIlike = (value: string): string =>
	value.replace(/[\\%_]/g, (char) => `\\${char}`);

const CONTACT_HARD_CAP = 200;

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

// ─── searchConversationsByContact ───────────────────────────────────────────

/**
 * Find conversations whose contact matches `query` by saved contact fields.
 *
 * - "phoneish" queries (digits-heavy) match against contacts.phone_e164.
 * - Otherwise matches against contacts.name, and (for email-like queries)
 *   contacts.email.
 * - Workspace-scoped on every query, hard-caps contacts at 200.
 * - Returns up to N conversations per matched contact (newest first).
 */
export const searchConversationsByContact = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	query: string,
	_options?: SearchOptions,
): Promise<{ results: ConversationSearchResult[]; total: number }> => {
	const trimmed = query.trim();
	if (!trimmed) {
		return { results: [], total: 0 };
	}

	const shouldSearchEmail = trimmed.includes("@");
	const phoneish = !shouldSearchEmail && isPhoneishQuery(trimmed);

	// 1) Find matching contacts in this workspace.
	// Phoneish query → phone_e164.
	// Text query → name, and (when query looks like an email) email too.
	const contactRowsByNameOrPhone = phoneish
		? await admin
				.from("contacts")
				.select("id, name, phone_e164, email")
				.eq("workspace_id", workspaceId)
				.ilike("phone_e164", `%${escapeIlike(digitsOnly(trimmed))}%`)
				.limit(CONTACT_HARD_CAP)
		: await admin
				.from("contacts")
				.select("id, name, phone_e164, email")
				.eq("workspace_id", workspaceId)
				.ilike("name", `%${escapeIlike(trimmed)}%`)
				.limit(CONTACT_HARD_CAP);

	if (contactRowsByNameOrPhone.error) {
		throw new Error(
			`search conversations by contact - fetch contacts: ${contactRowsByNameOrPhone.error.message}`,
		);
	}

	const contactRowsByEmail = shouldSearchEmail
		? await admin
				.from("contacts")
				.select("id, name, phone_e164, email")
				.eq("workspace_id", workspaceId)
				.ilike("email", `%${escapeIlike(trimmed)}%`)
				.limit(CONTACT_HARD_CAP)
		: { data: [], error: null };

	if (contactRowsByEmail.error) {
		throw new Error(
			`search conversations by contact - fetch contacts by email: ${contactRowsByEmail.error.message}`,
		);
	}

	const contactById = new Map<
		string,
		{ name: string | null; phone_e164: string; email: string | null }
	>();
	const matchedFieldByContactId = new Map<string, string>();

	for (const row of contactRowsByNameOrPhone.data ?? []) {
		if (contactById.size >= CONTACT_HARD_CAP && !contactById.has(row.id)) {
			continue;
		}
		contactById.set(row.id, {
			name: row.name,
			phone_e164: row.phone_e164,
			email: row.email,
		});
		matchedFieldByContactId.set(
			row.id,
			phoneish ? row.phone_e164 : (row.name ?? row.phone_e164),
		);
	}

	for (const row of contactRowsByEmail.data ?? []) {
		if (contactById.size >= CONTACT_HARD_CAP && !contactById.has(row.id)) {
			continue;
		}
		contactById.set(row.id, {
			name: row.name,
			phone_e164: row.phone_e164,
			email: row.email,
		});
		matchedFieldByContactId.set(
			row.id,
			row.email ?? row.name ?? row.phone_e164,
		);
	}

	if (contactById.size === 0) {
		return { results: [], total: 0 };
	}

	// 2) Find conversations belonging to those contacts in this workspace.
	// Tolerantly select archived_at as the generated types may lag.
	// biome-ignore lint/suspicious/noExplicitAny: archived_at column is not yet in generated types
	const conversationsResult = await (admin as any)
		.from("conversations")
		.select("id, contact_id, last_message_at, archived_at")
		.eq("workspace_id", workspaceId)
		.in("contact_id", Array.from(contactById.keys()))
		.is("archived_at", null)
		.order("last_message_at", { ascending: false });

	if (conversationsResult.error) {
		throw new Error(
			`search conversations by contact - fetch conversations: ${conversationsResult.error.message}`,
		);
	}

	const conversations = (conversationsResult.data ?? []) as Array<{
		id: string;
		contact_id: string;
		last_message_at: string;
		archived_at?: string | null;
	}>;

	// 3) Build one result per conversation, deduped by conversation id.
	const seen = new Set<string>();
	const results: ConversationSearchResult[] = [];
	for (const conv of conversations) {
		if (seen.has(conv.id)) continue;
		const contact = contactById.get(conv.contact_id);
		if (!contact) continue;
		seen.add(conv.id);
		const displayName = contact.name ?? contact.phone_e164;
		// `matchedFieldByContactId` is populated for every contact in
		// `contactById` (both the name/phone insertion loop and the email
		// loop set it before this point), so the fallback only fires for
		// future call sites that might add new contact-source loops without
		// updating the matched-field map. Use displayName as a safe default
		// rather than guessing which field matched.
		const matchedField =
			matchedFieldByContactId.get(conv.contact_id) ?? displayName;
		results.push({
			conversationId: conv.id,
			contactName: displayName,
			lastMessageAt: conv.last_message_at,
			matchCount: 1,
			topMatch: matchedField,
		});
	}

	return { results, total: results.length };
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

	const messageBodyResults = await searchConversationsByMessageBody(
		admin,
		workspaceId,
		query,
		options,
	);
	const contactResults = await searchConversationsByContact(
		admin,
		workspaceId,
		query,
		options,
	);

	// Union: prefer message-body entry; bump matchCount when a contact also
	// matched. Contact-only matches keep their matchCount=1.
	const merged = new Map<string, ConversationSearchResult>();
	for (const r of messageBodyResults.results) {
		merged.set(r.conversationId, r);
	}
	for (const r of contactResults.results) {
		const existing = merged.get(r.conversationId);
		if (existing) {
			merged.set(r.conversationId, {
				...existing,
				matchCount: existing.matchCount + 1,
			});
		} else {
			merged.set(r.conversationId, r);
		}
	}

	const ordered = Array.from(merged.values()).sort((a, b) => {
		if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
		const aMs = new Date(a.lastMessageAt).getTime();
		const bMs = new Date(b.lastMessageAt).getTime();
		return bMs - aMs;
	});

	const total = ordered.length;
	const paged = ordered.slice(offset, offset + limit);
	return { results: paged, total };
};

// ─── searchConversationsByMessageBody (internal) ────────────────────────────

/**
 * Original message-body grouped search, factored out so `searchConversations`
 * can union it with contact-name/phone matches.
 */
const searchConversationsByMessageBody = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	query: string,
	options?: SearchOptions,
): Promise<{ results: ConversationSearchResult[]; total: number }> => {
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
			(conversationResult.data ?? []).map((c) => c.contact_id).filter(Boolean),
		),
	];

	const contactResult =
		contactIds.length > 0
			? await admin
					.from("contacts")
					.select("id, name, phone_e164")
					.eq("workspace_id", workspaceId)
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

	const results: ConversationSearchResult[] = (conversationResult.data ?? [])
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
		.filter((r): r is ConversationSearchResult => r !== null);

	return { results, total: results.length };
};
