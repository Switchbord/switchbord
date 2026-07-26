// Twenty CRM sync event ledger (BORD-1001 foundation).
//
// DB-only: record pending events, claim + mark status transitions.
// NO HTTP calls. NO twenty-client-sdk import. Network dispatch is a later PR.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import type {
	TwentyCrmEventAction,
	TwentyCrmEventSource,
} from "./twenty-crm-events";

export type TwentyCrmSyncStatus =
	| "pending"
	| "in_flight"
	| "completed"
	| "failed"
	| "dry_run"
	| "skipped";

export type TwentyCrmSyncEvent = {
	readonly id: string;
	readonly workspaceId: string;
	readonly contactId: string;
	readonly conversationId: string | null;
	readonly messageId: string | null;
	readonly source: TwentyCrmEventSource;
	readonly twentyPersonId: string | null;
	readonly action: TwentyCrmEventAction;
	readonly status: TwentyCrmSyncStatus;
	readonly attempts: number;
	readonly lastError: string | null;
	readonly eventId: string;
	readonly payload: Record<string, unknown>;
	readonly createdAt: string;
	readonly completedAt: string | null;
};

export type RecordTwentyCrmSyncEventInput = {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly eventId: string;
	readonly source: TwentyCrmEventSource;
	readonly action: TwentyCrmEventAction;
	readonly payload: Record<string, unknown>;
	readonly conversationId?: string | null;
	readonly messageId?: string | null;
	readonly twentyPersonId?: string | null;
	/** Initial status; defaults to pending. dry_run/skipped allowed at insert. */
	readonly status?: Extract<
		TwentyCrmSyncStatus,
		"pending" | "dry_run" | "skipped"
	>;
};

type TwentyCrmSyncEventRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly contact_id: string;
	readonly conversation_id: string | null;
	readonly message_id: string | null;
	readonly source: string;
	readonly twenty_person_id: string | null;
	readonly action: string;
	readonly status: string;
	readonly attempts: number;
	readonly last_error: string | null;
	readonly event_id: string;
	readonly payload: Json;
	readonly created_at: string;
	readonly completed_at: string | null;
};

const EVENT_SELECT =
	"id, workspace_id, contact_id, conversation_id, message_id, source, twenty_person_id, action, status, attempts, last_error, event_id, payload, created_at, completed_at";

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const rowToEvent = (row: TwentyCrmSyncEventRow): TwentyCrmSyncEvent => ({
	id: row.id,
	workspaceId: row.workspace_id,
	contactId: row.contact_id,
	conversationId: row.conversation_id,
	messageId: row.message_id,
	source: row.source as TwentyCrmEventSource,
	twentyPersonId: row.twenty_person_id,
	action: row.action as TwentyCrmEventAction,
	status: row.status as TwentyCrmSyncStatus,
	attempts: row.attempts,
	lastError: row.last_error,
	eventId: row.event_id,
	payload: asRecord(row.payload),
	createdAt: row.created_at,
	completedAt: row.completed_at,
});

const readExistingByEventId = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly eventId: string },
): Promise<TwentyCrmSyncEvent | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_sync_events pending generated-types refresh.
	const result = await (admin as any)
		.from("twenty_crm_sync_events")
		.select(EVENT_SELECT)
		.eq("workspace_id", input.workspaceId)
		.eq("event_id", input.eventId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read twenty crm sync event: ${result.error.message}`);
	}
	if (!result.data) return null;
	return rowToEvent(result.data as TwentyCrmSyncEventRow);
};

/**
 * Record a ledger row idempotently on (workspace_id, event_id).
 * ON CONFLICT DO NOTHING semantics — returns the existing row when duplicated.
 */
export async function recordTwentyCrmSyncEventInSupabase(
	admin: SupabaseClient<Database>,
	input: RecordTwentyCrmSyncEventInput,
): Promise<{ event: TwentyCrmSyncEvent; inserted: boolean }> {
	const status = input.status ?? "pending";
	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_sync_events pending generated-types refresh.
	const result = await (admin as any)
		.from("twenty_crm_sync_events")
		.upsert(
			{
				workspace_id: input.workspaceId,
				contact_id: input.contactId,
				conversation_id: input.conversationId ?? null,
				message_id: input.messageId ?? null,
				source: input.source,
				twenty_person_id: input.twentyPersonId ?? null,
				action: input.action,
				status,
				attempts: 0,
				last_error: null,
				event_id: input.eventId,
				payload: input.payload as Json,
			},
			{
				onConflict: "workspace_id,event_id",
				ignoreDuplicates: true,
			},
		)
		.select(EVENT_SELECT);
	if (result.error) {
		throw new Error(`insert twenty crm sync event: ${result.error.message}`);
	}
	const insertedRow =
		((result.data ?? []) as TwentyCrmSyncEventRow[])[0] ?? null;
	if (insertedRow) {
		return { event: rowToEvent(insertedRow), inserted: true };
	}
	const existing = await readExistingByEventId(admin, input);
	if (existing) return { event: existing, inserted: false };
	throw new Error(
		`insert twenty crm sync event: duplicate row not found (${input.eventId})`,
	);
}

export async function getTwentyCrmSyncEventByEventIdFromSupabase(
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly eventId: string },
): Promise<TwentyCrmSyncEvent | null> {
	return readExistingByEventId(admin, input);
}

const markStatus = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly id: string;
		readonly status: TwentyCrmSyncStatus;
		readonly lastError?: string | null;
		readonly twentyPersonId?: string | null;
		readonly incrementAttempts?: boolean;
		readonly completed?: boolean;
	},
): Promise<TwentyCrmSyncEvent> => {
	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_sync_events pending generated-types refresh.
	const existingResult = await (admin as any)
		.from("twenty_crm_sync_events")
		.select(EVENT_SELECT)
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.id)
		.maybeSingle();
	if (existingResult.error) {
		throw new Error(
			`load twenty crm sync event: ${existingResult.error.message}`,
		);
	}
	if (!existingResult.data) {
		throw new Error(`twenty_crm_sync_event_not_found:${input.id}`);
	}
	const current = existingResult.data as TwentyCrmSyncEventRow;
	const patch: Record<string, unknown> = {
		status: input.status,
	};
	if (input.lastError !== undefined) {
		patch.last_error = input.lastError;
	}
	if (input.twentyPersonId !== undefined) {
		patch.twenty_person_id = input.twentyPersonId;
	}
	if (input.incrementAttempts) {
		patch.attempts = (current.attempts ?? 0) + 1;
	}
	if (input.completed) {
		patch.completed_at = new Date().toISOString();
	}

	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_sync_events pending generated-types refresh.
	const updateResult = await (admin as any)
		.from("twenty_crm_sync_events")
		.update(patch)
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.id)
		.select(EVENT_SELECT)
		.single();
	if (updateResult.error) {
		throw new Error(
			`update twenty crm sync event: ${updateResult.error.message}`,
		);
	}
	return rowToEvent(updateResult.data as TwentyCrmSyncEventRow);
};

export async function markTwentyCrmSyncEventInFlightInSupabase(
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly id: string },
): Promise<TwentyCrmSyncEvent> {
	return markStatus(admin, {
		...input,
		status: "in_flight",
		incrementAttempts: true,
		lastError: null,
	});
}

export async function markTwentyCrmSyncEventCompletedInSupabase(
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly id: string;
		readonly twentyPersonId?: string | null;
	},
): Promise<TwentyCrmSyncEvent> {
	return markStatus(admin, {
		workspaceId: input.workspaceId,
		id: input.id,
		status: "completed",
		twentyPersonId: input.twentyPersonId,
		lastError: null,
		completed: true,
	});
}

export async function markTwentyCrmSyncEventFailedInSupabase(
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly id: string;
		readonly lastError: string;
	},
): Promise<TwentyCrmSyncEvent> {
	return markStatus(admin, {
		workspaceId: input.workspaceId,
		id: input.id,
		status: "failed",
		lastError: input.lastError,
		completed: true,
	});
}

export async function markTwentyCrmSyncEventDryRunInSupabase(
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly id: string;
		readonly twentyPersonId?: string | null;
	},
): Promise<TwentyCrmSyncEvent> {
	return markStatus(admin, {
		workspaceId: input.workspaceId,
		id: input.id,
		status: "dry_run",
		twentyPersonId: input.twentyPersonId,
		lastError: null,
		completed: true,
	});
}

export async function markTwentyCrmSyncEventSkippedInSupabase(
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly id: string;
		readonly reason?: string | null;
	},
): Promise<TwentyCrmSyncEvent> {
	return markStatus(admin, {
		workspaceId: input.workspaceId,
		id: input.id,
		status: "skipped",
		lastError: input.reason ?? null,
		completed: true,
	});
}

export type ClaimTwentyCrmSyncEventInput = {
	readonly workspaceId: string;
	/** Statuses eligible to claim. Defaults to pending only. */
	readonly statuses?: readonly TwentyCrmSyncStatus[];
	readonly limit?: number;
};

/**
 * Claim the oldest eligible ledger row for a workspace by flipping it to
 * in_flight and bumping attempts. Application-level claim (no RPC yet) —
 * sufficient for the single-worker dry-run foundation; a SKIP LOCKED RPC can
 * land with the live dispatcher.
 */
export async function claimNextTwentyCrmSyncEventInSupabase(
	admin: SupabaseClient<Database>,
	input: ClaimTwentyCrmSyncEventInput,
): Promise<TwentyCrmSyncEvent | null> {
	const statuses = input.statuses ?? (["pending"] as const);
	const limit = Math.max(1, Math.min(input.limit ?? 1, 20));

	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_sync_events pending generated-types refresh.
	const candidates = await (admin as any)
		.from("twenty_crm_sync_events")
		.select(EVENT_SELECT)
		.eq("workspace_id", input.workspaceId)
		.in("status", [...statuses])
		.order("created_at", { ascending: true })
		.limit(limit);
	if (candidates.error) {
		throw new Error(
			`list twenty crm sync events for claim: ${candidates.error.message}`,
		);
	}
	const rows = (candidates.data ?? []) as TwentyCrmSyncEventRow[];
	for (const row of rows) {
		// Optimistic claim: only transition if still in an eligible status.
		// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_sync_events pending generated-types refresh.
		const claimed = await (admin as any)
			.from("twenty_crm_sync_events")
			.update({
				status: "in_flight",
				attempts: (row.attempts ?? 0) + 1,
				last_error: null,
			})
			.eq("workspace_id", input.workspaceId)
			.eq("id", row.id)
			.in("status", [...statuses])
			.select(EVENT_SELECT)
			.maybeSingle();
		if (claimed.error) {
			throw new Error(`claim twenty crm sync event: ${claimed.error.message}`);
		}
		if (claimed.data) {
			return rowToEvent(claimed.data as TwentyCrmSyncEventRow);
		}
	}
	return null;
}
