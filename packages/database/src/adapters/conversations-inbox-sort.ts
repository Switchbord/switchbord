// Inbox ordering by conversations.inbox_sort_at (migration 20261128010000).
//
// Campaign (broadcast) sends never advance inbox_sort_at; every other message
// does, through a trigger on messages. With INBOX_SORT_KEY=inbox_sort_at the
// inbox list has two tiers, each one indexed keyset range read:
//
//   1. main: inbox_sort_at IS NOT NULL, ordered by (inbox_sort_at, id) DESC;
//   2. unsorted: inbox_sort_at IS NULL (no inbox activity yet, for example a
//      conversation created by a campaign send), ordered by
//      (last_message_at, id) DESC.
//
// When the main tier runs out inside a page, the rest of the page comes from
// the start of the unsorted tier, so the hand-over never returns a short page.
//
// The flag is off by default, and the code then never touches the column: the
// inbox behaves exactly as before. If the flag is on but the migration is not
// applied, the first failing read marks the missing part (the column, or the
// label/assignee RPC alone) unavailable for a minute and the caller falls back
// to the previous ordering for the affected views.
//
// Cursors carry their order (tier "main" / "unsorted"; untagged = recency
// order), so a cursor from the other order is never read as this one: the
// list restarts from its first page instead.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";

export const INBOX_SORT_KEY_ENV = "INBOX_SORT_KEY";
export const INBOX_SORT_KEY_COLUMN = "inbox_sort_at";

/** PostgREST `.in()` URL-safe size, also the RPC's page cap. */
const MEMBERSHIP_PAGE_CAP = 200;
/** How long a missing column / RPC keeps the sort key off. */
const UNAVAILABLE_BACKOFF_MS = 60_000;
const FILTERED_IDS_RPC = "list_filtered_conversation_ids_by_inbox_sort";

/** What turned out to be missing: the column (all views) or the RPC (label/assignee views). */
export type InboxSortKeyPart = "column" | "rpc";

const unavailableUntil: Record<InboxSortKeyPart, number> = {
	column: 0,
	rpc: 0,
};

/** True when the server is configured to order the inbox by inbox_sort_at. */
export const isInboxSortKeyConfigured = (): boolean =>
	process.env[INBOX_SORT_KEY_ENV]?.trim() === INBOX_SORT_KEY_COLUMN;

/** Configured and the column is not backed off after a missing-column error. */
export const isInboxSortKeyEnabled = (now: number = Date.now()): boolean =>
	isInboxSortKeyConfigured() && now >= unavailableUntil.column;

/** Enabled, and the label/assignee RPC is not backed off either. */
export const isInboxSortKeyFilteredEnabled = (
	now: number = Date.now(),
): boolean => isInboxSortKeyEnabled(now) && now >= unavailableUntil.rpc;

/** Thrown when (part of) the migration that adds inbox_sort_at is not applied. */
export class InboxSortKeyUnavailableError extends Error {
	readonly part: InboxSortKeyPart;
	constructor(message: string, part: InboxSortKeyPart) {
		super(message);
		this.name = "InboxSortKeyUnavailableError";
		this.part = part;
	}
}

export const markInboxSortKeyUnavailable = (
	error: unknown,
	now: number = Date.now(),
): void => {
	const part: InboxSortKeyPart =
		error instanceof InboxSortKeyUnavailableError ? error.part : "column";
	unavailableUntil[part] = now + UNAVAILABLE_BACKOFF_MS;
	console.warn(
		`[inbox] INBOX_SORT_KEY=${INBOX_SORT_KEY_COLUMN} is set but the sort key ${part === "rpc" ? `RPC ${FILTERED_IDS_RPC}` : "column"} is unavailable (are migrations 20261128010000/20261128010100 applied?); using the previous ordering${part === "rpc" ? " for label/assignee views" : ""} for ${UNAVAILABLE_BACKOFF_MS / 1000}s: ${
			error instanceof Error ? error.message : String(error)
		}`,
	);
};

/** Test seam: clear the backoff. */
export const resetInboxSortKeyAvailabilityForTests = (): void => {
	unavailableUntil.column = 0;
	unavailableUntil.rpc = 0;
};

type PostgrestErrorLike = {
	readonly code?: string;
	readonly message?: string;
};

// 42703 undefined_column (Postgres), PGRST202 function not found and PGRST204
// column not found (PostgREST schema cache). Returns which part is missing.
export const classifyMissingInboxSortKeyError = (
	error: PostgrestErrorLike | null | undefined,
): InboxSortKeyPart | null => {
	if (!error) return null;
	const message = typeof error.message === "string" ? error.message : "";
	if (error.code === "PGRST202" || message.includes(FILTERED_IDS_RPC)) {
		return error.code === "PGRST202" ||
			/does not exist|could not find/i.test(message)
			? "rpc"
			: null;
	}
	if (error.code === "42703" || error.code === "PGRST204") return "column";
	return message.includes(INBOX_SORT_KEY_COLUMN) &&
		/does not exist|could not find/i.test(message)
		? "column"
		: null;
};

export const isMissingInboxSortKeyError = (
	error: PostgrestErrorLike | null | undefined,
): boolean => classifyMissingInboxSortKeyError(error) !== null;

const throwReadError = (error: PostgrestErrorLike, context: string): never => {
	const message = `${context}: ${error.message ?? "unknown error"}`;
	const part = classifyMissingInboxSortKeyError(error);
	if (part) {
		throw new InboxSortKeyUnavailableError(message, part);
	}
	throw new Error(message);
};

/**
 * v0.18.205 (finding 2c): the conversation updates that already advance
 * last_message_at for non-campaign activity also write inbox_sort_at, so the
 * trigger's UPDATE matches no row on those paths. Only while the flag is on;
 * if the column turns out to be missing, the update is retried without it
 * and the sort key backs off, so a misconfigured flag never fails a write.
 */
export const runWithInboxSortKeyWrite = async <
	T extends { readonly error: PostgrestErrorLike | null },
>(
	write: (sortKey: { inbox_sort_at?: string }) => PromiseLike<T>,
	sortAt: string,
): Promise<T> => {
	if (!isInboxSortKeyEnabled()) return write({});
	const result = await write({ inbox_sort_at: sortAt });
	if (classifyMissingInboxSortKeyError(result.error) === "column") {
		markInboxSortKeyUnavailable(
			new InboxSortKeyUnavailableError(
				`write conversation inbox_sort_at: ${result.error?.message ?? ""}`,
				"column",
			),
		);
		return write({});
	}
	return result;
};

export type InboxSortTier = "main" | "unsorted";

/**
 * Keyset cursor of the two-tier list. `lastMessageAt` carries the tier's key;
 * `tier` names the order the cursor belongs to.
 */
export type InboxSortKeyCursor = {
	readonly lastMessageAt: string;
	readonly id: string;
	readonly tier: InboxSortTier;
};

export type InboxSortKeyFilters = {
	readonly labelIds: readonly string[];
	readonly assigneeIds: readonly string[];
	readonly includeArchived?: boolean;
	readonly groupsOnly?: boolean;
};

type TierRows = {
	readonly rows: Row<"conversations">[];
	/** Keyset position after the last source row (null when none). */
	readonly end: { readonly sortAt: string; readonly id: string } | null;
	readonly exhausted: boolean;
};

const tierKeyColumn = (tier: InboxSortTier) =>
	tier === "main" ? INBOX_SORT_KEY_COLUMN : "last_message_at";

const readTierKey = (row: Row<"conversations">, tier: InboxSortTier) =>
	String(
		(row as unknown as Record<string, unknown>)[tierKeyColumn(tier)] ?? "",
	);

// Matches the group filter of the existing list paths and the RPC.
const CONVERSATION_GROUP_METADATA_OR =
	"metadata->>chatType.eq.group,metadata->>conversationType.eq.group,metadata->>type.eq.group,metadata->>isGroup.eq.true";

type ArchiveFilterable = {
	is: (column: string, value: null) => ArchiveFilterable;
	not: (column: string, operator: string, value: null) => ArchiveFilterable;
	or: (filters: string) => ArchiveFilterable;
	in: (column: string, values: readonly string[]) => ArchiveFilterable;
	order: (
		column: string,
		options: { readonly ascending: boolean },
	) => ArchiveFilterable;
	limit: (count: number) => ArchiveFilterable;
} & PromiseLike<{
	data: Row<"conversations">[] | null;
	error: PostgrestErrorLike | null;
}>;

const fetchTierRows = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	filters: InboxSortKeyFilters,
	tier: InboxSortTier,
	position: { readonly sortAt: string; readonly id: string } | null,
	limit: number,
): Promise<TierRows> => {
	const keyColumn = tierKeyColumn(tier);
	const usesMembership =
		filters.labelIds.length > 0 || filters.assigneeIds.length > 0;
	// biome-ignore lint/suspicious/noExplicitAny: inbox_sort_at is newer than the generated types.
	let query = (admin as any)
		.from("conversations")
		.select("*")
		.eq("workspace_id", workspaceId) as ArchiveFilterable;

	let membership: Array<{ conversation_id: string; sort_at: string }> | null =
		null;
	const membershipLimit = Math.min(limit, MEMBERSHIP_PAGE_CAP);
	if (usesMembership) {
		// biome-ignore lint/suspicious/noExplicitAny: RPC added by migration 20261128010000.
		const result = await (admin as any).rpc(
			"list_filtered_conversation_ids_by_inbox_sort",
			{
				p_workspace_id: workspaceId,
				p_label_ids: filters.labelIds.length > 0 ? filters.labelIds : null,
				p_assignee_ids:
					filters.assigneeIds.length > 0 ? filters.assigneeIds : null,
				p_limit: membershipLimit,
				p_unsorted: tier === "unsorted",
				p_cursor_sort_at: position?.sortAt ?? null,
				p_cursor_id: position?.id ?? null,
				p_include_archived: filters.includeArchived ?? false,
				p_groups_only: filters.groupsOnly ?? false,
			},
		);
		if (result.error) {
			throwReadError(result.error, "list filtered conversation ids by tier");
		}
		membership = (result.data ?? []) as Array<{
			conversation_id: string;
			sort_at: string;
		}>;
		if (membership.length === 0) {
			return { rows: [], end: null, exhausted: true };
		}
		query = query.in(
			"id",
			membership.map((row) => row.conversation_id),
		);
	}

	if (!filters.includeArchived) {
		query = query.is("archived_at", null);
	}
	if (filters.groupsOnly) {
		query = query.or(CONVERSATION_GROUP_METADATA_OR);
	}
	query =
		tier === "main"
			? query.not(INBOX_SORT_KEY_COLUMN, "is", null)
			: query.is(INBOX_SORT_KEY_COLUMN, null);
	if (!usesMembership && position) {
		query = query.or(
			`${keyColumn}.lt.${position.sortAt},and(${keyColumn}.eq.${position.sortAt},id.lt.${position.id})`,
		);
	}
	query = query
		.order(keyColumn, { ascending: false })
		.order("id", { ascending: false })
		.limit(limit);

	const result = await query;
	if (result.error) {
		throwReadError(result.error, `list conversations (${tier} tier)`);
	}
	const fetched = result.data ?? [];

	if (membership) {
		// Keep the RPC's keyset order; the follow-up read may drop rows whose
		// archive or group state changed in between.
		const byId = new Map(fetched.map((row) => [row.id, row]));
		const rows = membership.flatMap((entry) => {
			const row = byId.get(entry.conversation_id);
			return row ? [row] : [];
		});
		const last = membership[membership.length - 1];
		return {
			rows,
			end: last ? { sortAt: last.sort_at, id: last.conversation_id } : null,
			exhausted: membership.length < membershipLimit,
		};
	}
	const last = fetched[fetched.length - 1];
	return {
		rows: fetched,
		end: last ? { sortAt: readTierKey(last, tier), id: last.id } : null,
		exhausted: fetched.length < limit,
	};
};

export type InboxSortKeyPage = {
	readonly rows: Row<"conversations">[];
	/** Tier of each row in `rows` (same index). */
	readonly tiers: InboxSortTier[];
	readonly nextCursor: InboxSortKeyCursor | null;
};

const cursorFor = (
	tier: InboxSortTier,
	position: { readonly sortAt: string; readonly id: string },
): InboxSortKeyCursor => ({
	lastMessageAt: position.sortAt,
	id: position.id,
	tier,
});

/**
 * One page of the two-tier inbox list (rows only; the caller hydrates).
 * Throws InboxSortKeyUnavailableError when the migration is not applied.
 */
export const listInboxSortKeyPage = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly limit: number;
		readonly cursor?: {
			readonly lastMessageAt: string;
			readonly id: string;
			readonly tier?: string;
		} | null;
	} & InboxSortKeyFilters,
): Promise<InboxSortKeyPage> => {
	const limit = Math.max(1, Math.trunc(input.limit));
	const tier: InboxSortTier =
		input.cursor?.tier === "unsorted" ? "unsorted" : "main";
	const position = input.cursor
		? { sortAt: input.cursor.lastMessageAt, id: input.cursor.id }
		: null;
	const first = await fetchTierRows(
		admin,
		workspaceId,
		input,
		tier,
		position,
		limit,
	);
	const rows = [...first.rows];
	const tiers: InboxSortTier[] = rows.map(() => tier);

	if (tier === "main" && first.exhausted) {
		// The main tier ended inside this page: continue with the unsorted tier
		// from its start in the same response.
		const remaining = limit - rows.length;
		if (remaining <= 0) {
			return {
				rows,
				tiers,
				nextCursor: {
					lastMessageAt: "9999-12-31T23:59:59.999Z",
					id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
					tier: "unsorted",
				},
			};
		}
		const unsorted = await fetchTierRows(
			admin,
			workspaceId,
			input,
			"unsorted",
			null,
			remaining,
		);
		rows.push(...unsorted.rows);
		tiers.push(...unsorted.rows.map((): InboxSortTier => "unsorted"));
		return {
			rows,
			tiers,
			nextCursor:
				unsorted.exhausted || !unsorted.end
					? null
					: cursorFor("unsorted", unsorted.end),
		};
	}

	return {
		rows,
		tiers,
		nextCursor:
			first.exhausted || !first.end ? null : cursorFor(tier, first.end),
	};
};

/**
 * Next cursor once the active-flag overlay has kept only a prefix of the
 * page: resume after the last kept row, in its tier, so the displaced rows
 * come back on the next page.
 */
export const computeInboxSortKeyCursorAfterOverlay = (
	page: InboxSortKeyPage,
	recencyRowsForCursor: readonly Row<"conversations">[],
): InboxSortKeyCursor | null => {
	if (
		recencyRowsForCursor.length === 0 ||
		recencyRowsForCursor.length >= page.rows.length
	) {
		return page.nextCursor;
	}
	const index = recencyRowsForCursor.length - 1;
	const row = page.rows[index];
	const tier = page.tiers[index];
	if (!row || !tier) return page.nextCursor;
	return cursorFor(tier, { sortAt: readTierKey(row, tier), id: row.id });
};

/** The inboxSortAt a hydrated conversation carries, or undefined to omit it. */
export const readInboxSortAtForClient = (
	row: Row<"conversations">,
): string | null | undefined => {
	if (!isInboxSortKeyEnabled()) return undefined;
	const loose = row as unknown as Record<string, unknown>;
	if (!(INBOX_SORT_KEY_COLUMN in loose)) return undefined;
	const value = loose[INBOX_SORT_KEY_COLUMN];
	return typeof value === "string" ? value : null;
};
