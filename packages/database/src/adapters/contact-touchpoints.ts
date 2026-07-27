import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";

// Unified contact touchpoints timeline adapter.
//
// Append-only source of truth for per-contact interaction history across
// channels (WhatsApp, call, email, SMS, manual, system). Callers own backfill
// and live ingest; this module provides:
//   - recordContactTouchpoint: idempotent insert (ON CONFLICT DO NOTHING on the
//     partial unique key when external_id is present)
//   - listContactTouchpoints: newest-first keyset pagination on
//     (occurred_at DESC, id DESC)
//
// Table: public.contact_touchpoints (migration 20260722000000). Generated
// Database types lag this additive migration — queries cast via `any`.

/** Max chars stored in body_preview. Callers should pre-truncate; we enforce. */
export const CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX = 280;

export const CONTACT_TOUCHPOINT_CHANNELS = [
	"whatsapp",
	"call",
	"email",
	"sms",
	"manual",
	"system",
] as const;

export type ContactTouchpointChannel =
	(typeof CONTACT_TOUCHPOINT_CHANNELS)[number];

export const CONTACT_TOUCHPOINT_DIRECTIONS = [
	"inbound",
	"outbound",
	"internal",
] as const;

export type ContactTouchpointDirection =
	(typeof CONTACT_TOUCHPOINT_DIRECTIONS)[number];

export interface ContactTouchpoint {
	readonly id: string;
	readonly workspaceId: string;
	readonly contactId: string;
	readonly channel: ContactTouchpointChannel;
	readonly direction: ContactTouchpointDirection;
	/** Business/provider timestamp — authoritative for ordering. */
	readonly occurredAt: string;
	readonly summary: string | null;
	readonly bodyPreview: string | null;
	readonly conversationId: string | null;
	readonly messageId: string | null;
	readonly callEventId: string | null;
	readonly externalId: string | null;
	readonly metadata: Record<string, unknown>;
	readonly createdAt: string;
}

export interface RecordContactTouchpointInput {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly channel: ContactTouchpointChannel;
	readonly direction: ContactTouchpointDirection;
	/** Business/provider time (ISO). Required — do not substitute now(). */
	readonly occurredAt: string;
	readonly summary?: string | null;
	readonly bodyPreview?: string | null;
	readonly conversationId?: string | null;
	readonly messageId?: string | null;
	readonly callEventId?: string | null;
	/** Provider id (wamid, call_id, …). When set, insert is idempotent. */
	readonly externalId?: string | null;
	readonly metadata?: Record<string, unknown> | null;
}

export interface RecordContactTouchpointResult {
	readonly touchpoint: ContactTouchpoint | null;
	/** true when a new row was inserted; false when dedupe skipped a duplicate. */
	readonly inserted: boolean;
}

/** Keyset cursor: last row of the previous newest-first page. */
export interface ContactTouchpointCursor {
	readonly occurredAt: string;
	readonly id: string;
}

export interface ListContactTouchpointsInput {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly limit?: number;
	/** Exclusive upper bound on (occurred_at, id) for the next older page. */
	readonly before?: ContactTouchpointCursor | null;
}

export interface ListContactTouchpointsResult {
	readonly touchpoints: ContactTouchpoint[];
	readonly nextBefore: ContactTouchpointCursor | null;
}

const CHANNEL_SET = new Set<string>(CONTACT_TOUCHPOINT_CHANNELS);
const DIRECTION_SET = new Set<string>(CONTACT_TOUCHPOINT_DIRECTIONS);

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

interface ContactTouchpointRow {
	id: string;
	workspace_id: string;
	contact_id: string;
	channel: string;
	direction: string;
	occurred_at: string;
	summary: string | null;
	body_preview: string | null;
	conversation_id: string | null;
	message_id: string | null;
	call_event_id: string | null;
	external_id: string | null;
	metadata: Record<string, unknown> | null;
	created_at: string;
}

const trimmedOrNull = (value: string | null | undefined): string | null => {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
};

const truncatePreview = (value: string | null | undefined): string | null => {
	const trimmed = trimmedOrNull(value);
	if (!trimmed) return null;
	if (trimmed.length <= CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX) return trimmed;
	return trimmed.slice(0, CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX);
};

const normalizeLimit = (limit: number | undefined): number => {
	if (!Number.isFinite(limit ?? DEFAULT_LIST_LIMIT)) return DEFAULT_LIST_LIMIT;
	return Math.max(
		1,
		Math.min(Math.trunc(limit ?? DEFAULT_LIST_LIMIT), MAX_LIST_LIMIT),
	);
};

const mapRow = (row: ContactTouchpointRow): ContactTouchpoint => ({
	id: row.id,
	workspaceId: row.workspace_id,
	contactId: row.contact_id,
	channel: row.channel as ContactTouchpointChannel,
	direction: row.direction as ContactTouchpointDirection,
	occurredAt: row.occurred_at,
	summary: row.summary ?? null,
	bodyPreview: row.body_preview ?? null,
	conversationId: row.conversation_id ?? null,
	messageId: row.message_id ?? null,
	callEventId: row.call_event_id ?? null,
	externalId: row.external_id ?? null,
	metadata:
		row.metadata &&
		typeof row.metadata === "object" &&
		!Array.isArray(row.metadata)
			? row.metadata
			: {},
	createdAt: row.created_at,
});

const TOUCHPOINT_SELECT =
	"id, workspace_id, contact_id, channel, direction, occurred_at, summary, body_preview, conversation_id, message_id, call_event_id, external_id, metadata, created_at";

const assertRecordInput = (input: RecordContactTouchpointInput): void => {
	if (!trimmedOrNull(input.workspaceId)) {
		throw new Error("recordContactTouchpoint: workspaceId is required");
	}
	if (!trimmedOrNull(input.contactId)) {
		throw new Error("recordContactTouchpoint: contactId is required");
	}
	if (!CHANNEL_SET.has(input.channel)) {
		throw new Error(
			`recordContactTouchpoint: invalid channel "${String(input.channel)}"`,
		);
	}
	if (!DIRECTION_SET.has(input.direction)) {
		throw new Error(
			`recordContactTouchpoint: invalid direction "${String(input.direction)}"`,
		);
	}
	if (!trimmedOrNull(input.occurredAt)) {
		throw new Error("recordContactTouchpoint: occurredAt is required");
	}
};

/**
 * Idempotent append of one timeline row.
 *
 * When `externalId` is present, uses upsert + ignoreDuplicates on
 * (workspace_id, channel, external_id) — matching the partial unique index —
 * so webhook replay and backfill cannot double-insert. Duplicate returns
 * `{ inserted: false, touchpoint: existing | null }`.
 *
 * When `externalId` is absent (manual/system notes), always inserts a new row.
 */
export const recordContactTouchpoint = async (
	admin: SupabaseClient<Database>,
	input: RecordContactTouchpointInput,
): Promise<RecordContactTouchpointResult> => {
	assertRecordInput(input);

	const externalId = trimmedOrNull(input.externalId);
	const row = {
		workspace_id: input.workspaceId,
		contact_id: input.contactId,
		channel: input.channel,
		direction: input.direction,
		occurred_at: input.occurredAt,
		summary: trimmedOrNull(input.summary),
		body_preview: truncatePreview(input.bodyPreview),
		conversation_id: trimmedOrNull(input.conversationId),
		message_id: trimmedOrNull(input.messageId),
		call_event_id: trimmedOrNull(input.callEventId),
		external_id: externalId,
		metadata: (input.metadata ?? {}) as Json,
	};

	// biome-ignore lint/suspicious/noExplicitAny: contact_touchpoints pending generated-types refresh.
	const table = () => (admin as any).from("contact_touchpoints");

	if (externalId) {
		const upsertResult = await table()
			.upsert(row, {
				onConflict: "workspace_id,channel,external_id",
				ignoreDuplicates: true,
			})
			.select(TOUCHPOINT_SELECT);

		if (upsertResult.error) {
			throw new Error(`recordContactTouchpoint: ${upsertResult.error.message}`);
		}

		const insertedRow =
			((upsertResult.data ?? []) as ContactTouchpointRow[])[0] ?? null;
		if (insertedRow) {
			return { touchpoint: mapRow(insertedRow), inserted: true };
		}

		// Duplicate: load the existing row for a stable return shape.
		const existingResult = await table()
			.select(TOUCHPOINT_SELECT)
			.eq("workspace_id", input.workspaceId)
			.eq("channel", input.channel)
			.eq("external_id", externalId)
			.maybeSingle();

		if (existingResult.error) {
			throw new Error(
				`recordContactTouchpoint read existing: ${existingResult.error.message}`,
			);
		}

		const existing =
			(existingResult.data as ContactTouchpointRow | null) ?? null;
		return {
			touchpoint: existing ? mapRow(existing) : null,
			inserted: false,
		};
	}

	const insertResult = await table()
		.insert(row)
		.select(TOUCHPOINT_SELECT)
		.single();

	if (insertResult.error) {
		throw new Error(`recordContactTouchpoint: ${insertResult.error.message}`);
	}

	return {
		touchpoint: mapRow(insertResult.data as ContactTouchpointRow),
		inserted: true,
	};
};

/**
 * Newest-first keyset page of touchpoints for one contact.
 *
 * Cursor is `{ occurredAt, id }` of the last row of the prior page. Soft
 * keyset: `(occurred_at, id) < (before.occurredAt, before.id)` under DESC
 * order (match inbox message history / conversation list idiom).
 */
export const listContactTouchpoints = async (
	admin: SupabaseClient<Database>,
	input: ListContactTouchpointsInput,
): Promise<ListContactTouchpointsResult> => {
	const workspaceId = trimmedOrNull(input.workspaceId);
	const contactId = trimmedOrNull(input.contactId);
	if (!workspaceId) {
		throw new Error("listContactTouchpoints: workspaceId is required");
	}
	if (!contactId) {
		throw new Error("listContactTouchpoints: contactId is required");
	}

	const limit = normalizeLimit(input.limit);
	const fetchLimit = limit + 1;

	// biome-ignore lint/suspicious/noExplicitAny: contact_touchpoints pending generated-types refresh.
	let query = (admin as any)
		.from("contact_touchpoints")
		.select(TOUCHPOINT_SELECT)
		.eq("workspace_id", workspaceId)
		.eq("contact_id", contactId);

	if (input.before?.occurredAt && input.before?.id) {
		// Rows strictly older than the cursor under (occurred_at DESC, id DESC).
		query = query.or(
			`occurred_at.lt.${input.before.occurredAt},and(occurred_at.eq.${input.before.occurredAt},id.lt.${input.before.id})`,
		);
	}

	const result = await query
		.order("occurred_at", { ascending: false })
		.order("id", { ascending: false })
		.limit(fetchLimit);

	if (result.error) {
		throw new Error(`listContactTouchpoints: ${result.error.message}`);
	}

	const rows = (result.data ?? []) as ContactTouchpointRow[];
	const pageRows = rows.slice(0, limit);
	const touchpoints = pageRows.map(mapRow);

	const nextBefore: ContactTouchpointCursor | null =
		rows.length > limit && pageRows.length > 0
			? {
					occurredAt: pageRows[pageRows.length - 1].occurred_at,
					id: pageRows[pageRows.length - 1].id,
				}
			: null;

	return { touchpoints, nextBefore };
};
