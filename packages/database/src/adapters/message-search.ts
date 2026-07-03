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
	readonly topMessageId?: string | null;
	readonly topMessageCreatedAt?: string | null;
	readonly topMessageDirection?: string | null;
	readonly score?: number;
	readonly matchedFields?: readonly SearchMatchedField[];
}

export type SearchMatchedField = "message" | "name" | "phone" | "email";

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
 * Treat a query as "phoneish" when it contains at least 3 digits and digits
 * make up >= 50% of the trimmed length. This catches things like
 * "+1 (555) 123-4567" and operator suffix searches like "088", but won't
 * false-positive on "alice 4".
 */
export const isPhoneishQuery = (query: string): boolean => {
	const trimmed = query.trim();
	if (!trimmed) return false;
	const digits = digitsOnly(trimmed);
	if (digits.length < 3) return false;
	return digits.length / trimmed.length >= 0.5;
};

/** Escape `%` and `_` so user input cannot widen an ILIKE query. */
const escapeIlike = (value: string): string =>
	value.replace(/[\\%_]/g, (char) => `\\${char}`);

/**
 * Strip PostgREST `.or()` filter-grammar metacharacters from a token before it
 * is interpolated into an `or=(...)` expression. Commas separate clauses and
 * parentheses group them, so an un-stripped token like `acme, inc` or `a)`
 * would either inject extra OR predicates or produce malformed syntax that
 * PostgREST rejects with a 400 (turning a normal punctuated search into a 500).
 * These characters carry no meaning for name/phone/email substring matching, so
 * removing them is safe. Double quotes are also stripped to avoid opening a
 * quoted-value context. Apply BEFORE escapeIlike.
 */
const sanitizeOrToken = (value: string): string =>
	value.replace(/[(),"]/g, " ").trim();

const CONTACT_HARD_CAP = 1000;
const MESSAGE_BODY_SCAN_LIMIT = 500;
const POSTGREST_IN_BATCH_SIZE = 80;

const tokenizeSearchQuery = (query: string): string[] =>
	query
		.trim()
		.match(/[\p{L}\p{N}@.]+/gu)
		?.filter((token) => token.length > 0 && token.toUpperCase() !== "OR") ?? [];

const normalizeSearchToken = (value: string): string =>
	value
		.toLocaleLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^\p{L}\p{N}@.]+/gu, "")
		.trim();

const bodyMatchesAnyToken = (
	body: string | null | undefined,
	tokens: readonly string[],
): boolean => {
	const normalizedBody = (body ?? "")
		.toLocaleLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "");
	return tokens.some((token) => {
		const normalized = normalizeSearchToken(token);
		if (!normalized) return false;
		return normalizedBody.includes(normalized);
	});
};

const mergeMatchedFields = (
	...fieldSets: readonly (readonly SearchMatchedField[] | undefined)[]
): SearchMatchedField[] =>
	Array.from(new Set(fieldSets.flatMap((fields) => fields ?? [])));

type ConversationLookupRow = {
	readonly id: string;
	readonly contact_id: string;
	readonly last_message_at: string;
	readonly archived_at?: string | null;
};

type ContactLookupRow = {
	readonly id: string;
	readonly name: string | null;
	readonly phone_e164: string | null;
	readonly wa_id?: string | null;
	readonly email?: string | null;
};

const normalizeComparable = (value: string | null | undefined): string =>
	(value ?? "")
		.toLocaleLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.trim();

const chunk = <T>(values: readonly T[], size: number): T[][] => {
	const chunks: T[][] = [];
	for (let i = 0; i < values.length; i += size) {
		chunks.push(values.slice(i, i + size));
	}
	return chunks;
};

const fetchActiveConversationsByIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
): Promise<ConversationLookupRow[]> => {
	const rows: ConversationLookupRow[] = [];
	for (const batch of chunk(
		Array.from(new Set(conversationIds)),
		POSTGREST_IN_BATCH_SIZE,
	)) {
		if (batch.length === 0) continue;
		// biome-ignore lint/suspicious/noExplicitAny: archived_at may lag generated types.
		const result = await (admin as any)
			.from("conversations")
			.select("id, contact_id, last_message_at, archived_at")
			.eq("workspace_id", workspaceId)
			.in("id", batch)
			.is("archived_at", null);
		if (result.error) {
			throw new Error(
				`search conversations - fetch conversations: ${result.error.message}`,
			);
		}
		rows.push(...((result.data ?? []) as ConversationLookupRow[]));
	}
	return rows;
};

const fetchActiveConversationsByContactIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
): Promise<ConversationLookupRow[]> => {
	const rows: ConversationLookupRow[] = [];
	for (const batch of chunk(
		Array.from(new Set(contactIds)),
		POSTGREST_IN_BATCH_SIZE,
	)) {
		if (batch.length === 0) continue;
		// biome-ignore lint/suspicious/noExplicitAny: archived_at may lag generated types.
		const result = await (admin as any)
			.from("conversations")
			.select("id, contact_id, last_message_at, archived_at")
			.eq("workspace_id", workspaceId)
			.in("contact_id", batch)
			.is("archived_at", null)
			.order("last_message_at", { ascending: false });
		if (result.error) {
			throw new Error(
				`search conversations - fetch conversations by contact: ${result.error.message}`,
			);
		}
		rows.push(...((result.data ?? []) as ConversationLookupRow[]));
	}
	return rows;
};

const fetchContactsByIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
): Promise<Map<string, ContactLookupRow>> => {
	const contacts = new Map<string, ContactLookupRow>();
	for (const batch of chunk(
		Array.from(new Set(contactIds)),
		POSTGREST_IN_BATCH_SIZE,
	)) {
		if (batch.length === 0) continue;
		const result = await admin
			.from("contacts")
			.select("id, name, phone_e164, wa_id, email")
			.eq("workspace_id", workspaceId)
			.in("id", batch);
		if (result.error) {
			throw new Error(
				`search conversations - fetch contacts: ${result.error.message}`,
			);
		}
		for (const row of result.data ?? []) {
			contacts.set(row.id, row as ContactLookupRow);
		}
	}
	return contacts;
};

const contactDisplayName = (contact: ContactLookupRow): string =>
	contact.name ?? contact.phone_e164 ?? contact.wa_id ?? "Unknown";

const recencyBoost = (lastMessageAt: string): number => {
	const ageMs = Date.now() - new Date(lastMessageAt).getTime();
	if (!Number.isFinite(ageMs) || ageMs < 0) return 300;
	const ageHours = ageMs / 3_600_000;
	// Inbox search is operational recall, not a static document archive: recent
	// active chats should beat older-but-technically-stronger matches. Keep the
	// first 48h continuous so a chat from two hours ago outranks one from
	// yesterday even when both are in the same coarse "recent" bucket.
	if (ageHours <= 48) return Math.max(60, Math.round(300 - ageHours * 5));
	if (ageHours <= 24 * 7) return 100;
	if (ageHours <= 24 * 30) return 50;
	if (ageHours <= 24 * 90) return 20;
	return 0;
};

const searchSortScore = (result: ConversationSearchResult): number =>
	(result.score ?? 0) + recencyBoost(result.lastMessageAt);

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

	const shouldSearchEmail = trimmed.includes("@") || trimmed.includes(".");
	const digits = digitsOnly(trimmed);
	const phoneish = !shouldSearchEmail && isPhoneishQuery(trimmed);
	const normalizedQuery = normalizeComparable(trimmed);

	// 1) Find matching contacts in this workspace. Keep this contact prefetch
	// deliberately broad (1k) and score AFTER joining conversations so common
	// names like "Angela" do not get dropped by an arbitrary first-200 cap before
	// recency/relevance can run.
	const contactRowsByNameOrPhone = phoneish
		? await admin
				.from("contacts")
				.select("id, name, phone_e164, wa_id, email")
				.eq("workspace_id", workspaceId)
				.or(
					[
						`phone_e164.ilike.%${escapeIlike(digits)}%`,
						`wa_id.ilike.%${escapeIlike(digits)}%`,
					].join(","),
				)
				.limit(CONTACT_HARD_CAP)
		: await admin
				.from("contacts")
				.select("id, name, phone_e164, wa_id, email")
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
				.select("id, name, phone_e164, wa_id, email")
				.eq("workspace_id", workspaceId)
				.ilike("email", `%${escapeIlike(trimmed)}%`)
				.limit(CONTACT_HARD_CAP)
		: { data: [], error: null };

	if (contactRowsByEmail.error) {
		throw new Error(
			`search conversations by contact - fetch contacts by email: ${contactRowsByEmail.error.message}`,
		);
	}

	const contactById = new Map<string, ContactLookupRow>();
	const matchedFieldByContactId = new Map<string, string>();
	const matchedFieldKindByContactId = new Map<string, SearchMatchedField>();
	const scoreByContactId = new Map<string, number>();

	const addContact = (row: ContactLookupRow, fieldKind: SearchMatchedField) => {
		if (contactById.size >= CONTACT_HARD_CAP && !contactById.has(row.id)) {
			return;
		}
		contactById.set(row.id, row);

		const phoneDigits = digitsOnly(row.phone_e164 ?? "");
		const waDigits = digitsOnly(row.wa_id ?? "");
		const normalizedName = normalizeComparable(row.name);
		const normalizedEmail = normalizeComparable(row.email);

		let matchedField = row.name ?? row.phone_e164 ?? row.wa_id ?? "";
		let score = 120;
		let kind = fieldKind;
		if (phoneish) {
			matchedField = row.phone_e164 ?? row.wa_id ?? "";
			kind = "phone";
			score =
				phoneDigits === digits || waDigits === digits
					? 190
					: phoneDigits.endsWith(digits) || waDigits.endsWith(digits)
						? 180
						: 155;
		} else if (shouldSearchEmail && normalizedEmail.includes(normalizedQuery)) {
			matchedField = row.email ?? row.name ?? row.phone_e164 ?? "";
			kind = "email";
			score = normalizedEmail === normalizedQuery ? 175 : 150;
		} else {
			matchedField = row.name ?? row.phone_e164 ?? row.wa_id ?? "";
			kind = "name";
			score =
				normalizedName === normalizedQuery
					? 185
					: normalizedName.startsWith(normalizedQuery)
						? 150
						: 135;
		}

		const previousScore =
			scoreByContactId.get(row.id) ?? Number.NEGATIVE_INFINITY;
		if (score >= previousScore) {
			matchedFieldByContactId.set(row.id, matchedField);
			matchedFieldKindByContactId.set(row.id, kind);
			scoreByContactId.set(row.id, score);
		}
	};

	for (const row of contactRowsByNameOrPhone.data ?? []) {
		addContact(row as ContactLookupRow, phoneish ? "phone" : "name");
	}
	for (const row of contactRowsByEmail.data ?? []) {
		addContact(row as ContactLookupRow, "email");
	}

	if (contactById.size === 0) {
		return { results: [], total: 0 };
	}

	// 2) Find conversations belonging to those contacts in this workspace.
	const conversations = await fetchActiveConversationsByContactIds(
		admin,
		workspaceId,
		Array.from(contactById.keys()),
	);

	// 3) Build one result per conversation, deduped by conversation id.
	const seen = new Set<string>();
	const results: ConversationSearchResult[] = [];
	for (const conv of conversations) {
		if (seen.has(conv.id)) continue;
		const contact = contactById.get(conv.contact_id);
		if (!contact) continue;
		seen.add(conv.id);
		const displayName = contactDisplayName(contact);
		const matchedField =
			matchedFieldByContactId.get(conv.contact_id) ?? displayName;
		const matchedFieldKind =
			matchedFieldKindByContactId.get(conv.contact_id) ?? "name";
		results.push({
			conversationId: conv.id,
			contactName: displayName,
			lastMessageAt: conv.last_message_at,
			matchCount: 1,
			topMatch: matchedField,
			matchedFields: [matchedFieldKind],
			score: scoreByContactId.get(conv.contact_id) ?? 120,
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

	const tokens = tokenizeSearchQuery(query);
	const tokenBodyResults = await searchConversationsByTokens(
		admin,
		workspaceId,
		query,
		options,
	);
	const messageBodyResults =
		tokens.length >= 2
			? await searchConversationsByMessageBody(
					admin,
					workspaceId,
					query,
					options,
				)
			: { results: [], total: 0 };
	const contactResults = await searchConversationsByContact(
		admin,
		workspaceId,
		query,
		options,
	);
	// Combined "contact token + message token" pass (e.g. "Maria invoice"): a
	// conversation whose CONTACT matches one token and whose MESSAGES match
	// another. Neither the whole-query contact ilike nor the all-tokens message
	// FTS can find these on their own.
	const combinedResults = await searchConversationsCombined(
		admin,
		workspaceId,
		query,
		options,
	);

	// Union every signal into one conversation-first result. Relevance is scored
	// before recency: exact-ish phone/email/name matches and mixed contact+message
	// hits outrank generic body hits, while last_message_at breaks ties.
	const merged = new Map<string, ConversationSearchResult>();
	const mergeResult = (result: ConversationSearchResult, boost = 0) => {
		const existing = merged.get(result.conversationId);
		if (!existing) {
			merged.set(result.conversationId, {
				...result,
				score: (result.score ?? 0) + boost,
			});
			return;
		}
		const boostedResultScore = (result.score ?? 0) + boost;
		const existingScore = existing.score ?? 0;
		const resultHasMessage = result.matchedFields?.includes("message") ?? false;
		const existingHasMessage =
			existing.matchedFields?.includes("message") ?? false;
		const preferResultForDisplayedMatch = resultHasMessage
			? !existingHasMessage || boostedResultScore >= existingScore
			: existingHasMessage
				? false
				: boostedResultScore > existingScore;
		merged.set(result.conversationId, {
			...existing,
			matchCount: existing.matchCount + result.matchCount,
			topMatch: preferResultForDisplayedMatch
				? result.topMatch
				: existing.topMatch || result.topMatch,
			topMessageId: preferResultForDisplayedMatch
				? (result.topMessageId ?? existing.topMessageId)
				: existing.topMessageId,
			topMessageCreatedAt: preferResultForDisplayedMatch
				? (result.topMessageCreatedAt ?? existing.topMessageCreatedAt)
				: existing.topMessageCreatedAt,
			topMessageDirection: preferResultForDisplayedMatch
				? (result.topMessageDirection ?? existing.topMessageDirection)
				: existing.topMessageDirection,
			matchedFields: mergeMatchedFields(
				existing.matchedFields,
				result.matchedFields,
			),
			score: existingScore + boostedResultScore,
		});
	};
	for (const r of tokenBodyResults.results) mergeResult(r);
	for (const r of messageBodyResults.results) mergeResult(r);
	for (const r of contactResults.results) mergeResult(r);
	for (const r of combinedResults.results) mergeResult(r, 40);

	const ordered = Array.from(merged.values()).sort((a, b) => {
		const scoreDelta = searchSortScore(b) - searchSortScore(a);
		if (scoreDelta !== 0) return scoreDelta;
		if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
		const aMs = new Date(a.lastMessageAt).getTime();
		const bMs = new Date(b.lastMessageAt).getTime();
		return bMs - aMs;
	});

	const total = ordered.length;
	const paged = ordered.slice(offset, offset + limit);
	return { results: paged, total };
};

// ─── searchConversationsCombined (internal) ─────────────────────────────────

const COMBINED_CONVERSATION_ID_BATCH = 80;

/**
 * Combined "contact token + message token" search.
 *
 * For a multi-word query like "Maria invoice", find conversations where the
 * CONTACT matches at least one token (name / phone / email) AND a MESSAGE body
 * matches the full query. This is the case neither single-purpose path covers:
 * the whole-query contact ilike won't match a contact named just "Maria", and
 * the all-tokens message FTS would require both "maria" and "invoice" in one
 * message.
 *
 * Strategy:
 *   1. Tokenize on whitespace (ignore empty tokens). Only runs for 2+ tokens.
 *   2. Find candidate contacts matching ANY token via name/phone/email ilike
 *      (workspace-scoped, hard-capped).
 *   3. Collect their non-archived conversation ids.
 *   4. Full-text search message bodies (the full query, type:"plain")
 *      CONSTRAINED to those conversation ids (batched to respect URL limits).
 *   5. Return one result per matched conversation; topMatch is the message body.
 *
 * Returns empty when fewer than 2 tokens or nothing matched, so callers fall
 * back cleanly to the existing single-signal behavior.
 */
export const searchConversationsCombined = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	query: string,
	_options?: SearchOptions,
): Promise<{ results: ConversationSearchResult[]; total: number }> => {
	const trimmed = query.trim();
	const tokens = tokenizeSearchQuery(trimmed);
	// Combined search only makes sense with at least two tokens (one for the
	// contact, one for the message). Single-token queries are fully handled by
	// the contact + message-body paths.
	if (tokens.length < 2) {
		return { results: [], total: 0 };
	}

	// 1) Candidate contacts: match ANY token against name / phone / email.
	const candidateContactIds = new Set<string>();
	const contactById = new Map<string, ContactLookupRow>();
	const contactMatchedTokensById = new Map<string, Set<string>>();
	for (const token of tokens) {
		if (candidateContactIds.size >= CONTACT_HARD_CAP) break;
		// Sanitize PostgREST or-grammar metacharacters BEFORE escaping ILIKE
		// wildcards. A token like "acme," or "a)" would otherwise break the
		// or=(...) expression. Skip tokens that sanitize to empty.
		const safeToken = sanitizeOrToken(token);
		if (!safeToken) continue;
		const escaped = escapeIlike(safeToken);
		const digits = digitsOnly(safeToken);
		// Build OR of name/email (and phone/wa_id when the token has enough
		// digits). Three-digit suffixes are common operator lookups ("088").
		const orClauses = [`name.ilike.%${escaped}%`, `email.ilike.%${escaped}%`];
		if (digits.length >= 3) {
			orClauses.push(`phone_e164.ilike.%${escapeIlike(digits)}%`);
			orClauses.push(`wa_id.ilike.%${escapeIlike(digits)}%`);
		}
		const { data, error } = await admin
			.from("contacts")
			.select("id, name, phone_e164, wa_id, email")
			.eq("workspace_id", workspaceId)
			.or(orClauses.join(","))
			.limit(CONTACT_HARD_CAP);
		if (error) {
			throw new Error(
				`search conversations combined - fetch contacts: ${error.message}`,
			);
		}
		for (const row of data ?? []) {
			if (
				candidateContactIds.size >= CONTACT_HARD_CAP &&
				!candidateContactIds.has(row.id)
			) {
				continue;
			}
			candidateContactIds.add(row.id);
			contactById.set(row.id, row as ContactLookupRow);
			const normalizedToken = normalizeSearchToken(safeToken);
			if (normalizedToken) {
				if (!contactMatchedTokensById.has(row.id)) {
					contactMatchedTokensById.set(row.id, new Set());
				}
				contactMatchedTokensById.get(row.id)?.add(normalizedToken);
			}
		}
	}

	if (candidateContactIds.size === 0) {
		return { results: [], total: 0 };
	}

	// 2) Conversations for those contacts (non-archived), workspace-scoped.
	// Batch this lookup; common contact tokens can otherwise build a huge
	// PostgREST `.in(...)` URL and fail before ranking starts.
	const candidateConversations = await fetchActiveConversationsByContactIds(
		admin,
		workspaceId,
		Array.from(candidateContactIds),
	);
	if (candidateConversations.length === 0) {
		return { results: [], total: 0 };
	}
	const lastMessageAtByConversation = new Map<string, string>();
	const contactIdByConversation = new Map<string, string>();
	for (const conv of candidateConversations) {
		lastMessageAtByConversation.set(conv.id, conv.last_message_at);
		contactIdByConversation.set(conv.id, conv.contact_id);
	}
	const candidateConversationIds = candidateConversations.map(
		(conversation) => conversation.id,
	);

	// 3) Message-body FTS constrained to candidate conversations. We OR the
	// tokens (websearch syntax) rather than AND them: the contact already
	// matched one token (e.g. "maria"), so a message only needs to match the
	// OTHER token (e.g. "invoice"). plainto_tsquery would AND every token and
	// miss "your invoice is ready". Strip websearch operator characters from
	// each token (leading "-" = negation, stray quotes = phrase) so user
	// punctuation can't flip the query's meaning, then OR them. Batch the .in()
	// to keep URLs bounded.
	const websearchQuery = tokens.join(" OR ");
	const topMatchByConversation = new Map<string, string>();
	const topMessageByConversation = new Map<
		string,
		{
			id: string;
			created_at: string;
			direction: string;
		}
	>();
	const messageMatchedTokensByConversation = new Map<string, Set<string>>();
	for (
		let i = 0;
		i < candidateConversationIds.length;
		i += COMBINED_CONVERSATION_ID_BATCH
	) {
		const batch = candidateConversationIds.slice(
			i,
			i + COMBINED_CONVERSATION_ID_BATCH,
		);
		const { data, error } = await admin
			.from("messages")
			.select("id, conversation_id, body, direction, created_at")
			.eq("workspace_id", workspaceId)
			.in("conversation_id", batch)
			.textSearch("search_vector", websearchQuery, {
				type: "websearch",
				config: "english",
			})
			.order("created_at", { ascending: false });
		if (error) {
			throw new Error(
				`search conversations combined - fetch messages: ${error.message}`,
			);
		}
		for (const msg of data ?? []) {
			const contactId = contactIdByConversation.get(msg.conversation_id);
			const contactTokens = contactId
				? (contactMatchedTokensById.get(contactId) ?? new Set<string>())
				: new Set<string>();
			const messageTokens = tokens
				.map((token) => normalizeSearchToken(token))
				.filter(
					(token) =>
						token.length > 0 &&
						!contactTokens.has(token) &&
						bodyMatchesAnyToken(msg.body, [token]),
				);
			if (messageTokens.length === 0) {
				continue;
			}
			if (!topMatchByConversation.has(msg.conversation_id)) {
				topMatchByConversation.set(msg.conversation_id, msg.body ?? "");
				topMessageByConversation.set(msg.conversation_id, {
					id: msg.id,
					created_at: msg.created_at,
					direction: msg.direction,
				});
			}
			if (!messageMatchedTokensByConversation.has(msg.conversation_id)) {
				messageMatchedTokensByConversation.set(msg.conversation_id, new Set());
			}
			const matched = messageMatchedTokensByConversation.get(
				msg.conversation_id,
			);
			for (const token of messageTokens) {
				matched?.add(token);
			}
		}
	}

	if (topMatchByConversation.size === 0) {
		return { results: [], total: 0 };
	}

	const results: ConversationSearchResult[] = [];
	for (const [conversationId, topMatch] of topMatchByConversation) {
		const contactId = contactIdByConversation.get(conversationId);
		const contact = contactId ? contactById.get(contactId) : undefined;
		const topMessage = topMessageByConversation.get(conversationId);
		results.push({
			conversationId,
			contactName: contact ? contactDisplayName(contact) : "Unknown",
			lastMessageAt:
				lastMessageAtByConversation.get(conversationId) ??
				new Date(0).toISOString(),
			// A combined hit carries two signals (contact token + message token),
			// so it starts at matchCount 2 to outrank pure single-signal matches
			// even when it is the only entry for this conversation.
			matchCount: 2,
			topMatch,
			topMessageId: topMessage?.id,
			topMessageCreatedAt: topMessage?.created_at,
			topMessageDirection: topMessage?.direction,
			matchedFields: ["name", "message"],
			score: 80,
		});
	}

	return { results, total: results.length };
};

const searchConversationsByTokens = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	query: string,
	options?: SearchOptions,
): Promise<{ results: ConversationSearchResult[]; total: number }> => {
	const tokens = tokenizeSearchQuery(query);
	if (tokens.length === 0) {
		return { results: [], total: 0 };
	}

	const websearchQuery = tokens.join(" OR ");
	const messageQuery = admin
		.from("messages")
		.select("id, conversation_id, body, direction, created_at")
		.eq("workspace_id", workspaceId)
		.textSearch("search_vector", websearchQuery, {
			type: "websearch",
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

	const { data: messageData, error: messageError } = await messageQuery
		.order("created_at", { ascending: false })
		.limit(MESSAGE_BODY_SCAN_LIMIT);

	if (messageError) {
		throw new Error(`search conversations by tokens: ${messageError.message}`);
	}

	const conversationMap = new Map<
		string,
		{
			matchCount: number;
			topMatch: string;
			topMessageId: string;
			topMessageCreatedAt: string;
			topMessageDirection: string;
			matchedTokens: Set<string>;
		}
	>();

	for (const msg of messageData ?? []) {
		const matchedTokens = tokens.filter((token) =>
			bodyMatchesAnyToken(msg.body, [token]),
		);
		if (matchedTokens.length === 0) continue;
		const existing = conversationMap.get(msg.conversation_id);
		if (existing) {
			existing.matchCount += 1;
			for (const token of matchedTokens) existing.matchedTokens.add(token);
		} else {
			conversationMap.set(msg.conversation_id, {
				matchCount: 1,
				topMatch: msg.body ?? "",
				topMessageId: msg.id,
				topMessageCreatedAt: msg.created_at,
				topMessageDirection: msg.direction,
				matchedTokens: new Set(matchedTokens),
			});
		}
	}

	const conversationIds = Array.from(conversationMap.keys());
	if (conversationIds.length === 0) {
		return { results: [], total: 0 };
	}

	const conversationRows = await fetchActiveConversationsByIds(
		admin,
		workspaceId,
		conversationIds,
	);
	const contactIds = conversationRows.map((c) => c.contact_id).filter(Boolean);
	const contactsById = await fetchContactsByIds(admin, workspaceId, contactIds);

	const results: ConversationSearchResult[] = [];
	for (const conv of conversationRows) {
		const match = conversationMap.get(conv.id);
		if (!match) continue;
		const tokenCoverage = match.matchedTokens.size;
		const contact = contactsById.get(conv.contact_id);
		results.push({
			conversationId: conv.id,
			contactName: contact ? contactDisplayName(contact) : "Unknown",
			lastMessageAt: conv.last_message_at,
			matchCount: Math.max(match.matchCount, tokenCoverage),
			topMatch: match.topMatch,
			topMessageId: match.topMessageId,
			topMessageCreatedAt: match.topMessageCreatedAt,
			topMessageDirection: match.topMessageDirection,
			matchedFields: ["message"],
			score: 25 + tokenCoverage * 10 + Math.min(match.matchCount, 5),
		});
	}

	return { results, total: results.length };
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
		.select("id, conversation_id, body, direction, created_at")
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

	const { data: messageData, error: messageError } = await messageQuery
		.order("created_at", { ascending: false })
		.limit(MESSAGE_BODY_SCAN_LIMIT);

	if (messageError) {
		throw new Error(`search conversations: ${messageError.message}`);
	}

	const conversationMap = new Map<
		string,
		{
			matchCount: number;
			topMatch: string;
			topMessageId: string;
			topMessageCreatedAt: string;
			topMessageDirection: string;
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
				topMessageId: msg.id,
				topMessageCreatedAt: msg.created_at,
				topMessageDirection: msg.direction,
			});
		}
	}

	const conversationIds = Array.from(conversationMap.keys());
	if (conversationIds.length === 0) {
		return { results: [], total: 0 };
	}

	const conversationRows = await fetchActiveConversationsByIds(
		admin,
		workspaceId,
		conversationIds,
	);
	const contactsById = await fetchContactsByIds(
		admin,
		workspaceId,
		conversationRows.map((conversation) => conversation.contact_id),
	);

	const results: ConversationSearchResult[] = [];
	for (const conv of conversationRows) {
		const match = conversationMap.get(conv.id);
		if (!match) continue;
		const contact = contactsById.get(conv.contact_id);
		results.push({
			conversationId: conv.id,
			contactName: contact ? contactDisplayName(contact) : "Unknown",
			lastMessageAt: conv.last_message_at,
			matchCount: match.matchCount,
			topMatch: match.topMatch,
			topMessageId: match.topMessageId,
			topMessageCreatedAt: match.topMessageCreatedAt,
			topMessageDirection: match.topMessageDirection,
			matchedFields: ["message"],
			score: 90 + Math.min(match.matchCount, 10),
		});
	}

	return { results, total: results.length };
};
