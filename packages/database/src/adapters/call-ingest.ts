import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { normalizePhoneNumber } from "./contacts";

/**
 * Provider-agnostic inbound call ingestion.
 *
 * Resolves the caller to a workspace contact (creating one when the number is
 * usable and unknown), then idempotently writes a `call_events` row keyed on
 * `(workspace_id, call_id)`. Contact resolution mirrors the inbound-message
 * path in `upsertInboundContact` (same required columns / defaults) and reuses
 * `normalizePhoneNumber` — never a second phone normalizer.
 *
 * HTTP/webhook entrypoints, touchpoint timeline writes, and CRM sync are
 * intentionally out of scope (follow-up PRs / other agents).
 */

/** Tokens that carriers / PBXes emit instead of a real caller id. */
const WITHHELD_CALLER_TOKENS = new Set([
	"anonymous",
	"private",
	"withheld",
	"unknown",
	"restricted",
	"blocked",
	"unavailable",
	"noid",
	"no_caller_id",
	"no-caller-id",
]);

/** Default pathway for generic inbound ingest (distinct from missed-call recovery pathways). */
const DEFAULT_PATHWAY_ID = "inbound";

export type CallDirection = "inbound" | "outbound";

export type IngestInboundCallInput = {
	readonly workspaceId: string;
	/** Provider-stable call identifier. Forms the idempotency key with workspaceId. */
	readonly callId: string;
	/**
	 * Raw caller id from the provider. May be null/empty/"anonymous"/garbage —
	 * unusable values skip contact creation and leave contact_id NULL.
	 */
	readonly callerPhone?: string | null;
	/** When the call occurred (ISO-8601). Stored as call_events.missed_at. */
	readonly occurredAt: string;
	readonly direction?: CallDirection;
	readonly agentName?: string | null;
	readonly voicemailTranscript?: string | null;
	readonly customerName?: string | null;
	/** Opaque provider payload preserved on the row (must be a JSON object). */
	readonly rawPayload?: unknown;
	/**
	 * Optional pathway override. Defaults to `"inbound"`. Existing missed-call
	 * recovery paths keep their own pathway_ids.
	 */
	readonly pathwayId?: string;
};

export type IngestInboundCallResult = {
	readonly contactId: string | null;
	readonly callEventId: string;
	/** True only when this invocation created a brand-new contacts row. */
	readonly contactCreated: boolean;
};

type CallEventRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly call_id: string;
	readonly contact_id: string | null;
	readonly is_known_contact: boolean;
	readonly caller_phone: string;
};

type ContactRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly phone_e164: string;
};

const callEventsTable = (admin: SupabaseClient<Database>) =>
	// biome-ignore lint/suspicious/noExplicitAny: generated DB types lag this migration; keep cast local to this adapter.
	(admin as any).from("call_events");

/**
 * Returns a usable E.164 phone, or null when the caller id is withheld /
 * anonymous / unparseable and must not become a junk contact.
 */
export const resolveUsableCallerPhone = (
	callerPhone: string | null | undefined,
): string | null => {
	if (callerPhone == null) return null;
	const trimmed = String(callerPhone).trim();
	if (!trimmed) return null;
	if (WITHHELD_CALLER_TOKENS.has(trimmed.toLowerCase())) return null;

	// Digits-only probe before touching the normalizer: pure letters become "+"
	// after strip, which is never a real number.
	const digitCount = trimmed.replace(/\D+/g, "").length;
	if (digitCount < 8) return null;

	let normalized: string;
	try {
		normalized = normalizePhoneNumber(trimmed);
	} catch {
		// normalizePhoneNumber is not expected to throw, but never let a bad
		// number crash ingestion — record the call without a contact instead.
		return null;
	}

	if (!normalized.startsWith("+")) return null;
	const normalizedDigits = normalized.replace(/\D+/g, "");
	// E.164 upper bound is 15 digits; below 8 is too short to be a real number.
	if (normalizedDigits.length < 8 || normalizedDigits.length > 15) {
		return null;
	}
	return normalized;
};

const asPayloadObject = (rawPayload: unknown): Record<string, unknown> => {
	if (
		rawPayload &&
		typeof rawPayload === "object" &&
		!Array.isArray(rawPayload)
	) {
		return rawPayload as Record<string, unknown>;
	}
	if (rawPayload === undefined) {
		return {};
	}
	return { value: rawPayload, type: typeof rawPayload };
};

const loadCallEventByCallId = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	callId: string,
): Promise<CallEventRow | null> => {
	const result = await callEventsTable(admin)
		.select(
			"id, workspace_id, call_id, contact_id, is_known_contact, caller_phone",
		)
		.eq("workspace_id", workspaceId)
		.eq("call_id", callId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`load call_events by call_id: ${(result.error as { message?: string }).message ?? "unknown"}`,
		);
	}
	return (result.data as CallEventRow | null) ?? null;
};

const loadContactByPhone = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	phoneE164: string,
): Promise<ContactRow | null> => {
	// Prefer the oldest row when duplicates exist (same tolerance as
	// upsertInboundContact — `.maybeSingle()` would throw on >1 match).
	const result = await admin
		.from("contacts")
		.select("id, workspace_id, phone_e164")
		.eq("workspace_id", workspaceId)
		.eq("phone_e164", phoneE164)
		.order("created_at", { ascending: true })
		.limit(2);

	if (result.error) {
		throw new Error(`load contact by phone: ${result.error.message}`);
	}
	const row = result.data?.[0] as ContactRow | undefined;
	return row ?? null;
};

/**
 * Create a contact for an inbound call, mirroring the insert shape used by
 * `upsertInboundContact` (subscriber_status + last_inbound_at + last_seen_at).
 * No wa_id — these callers come from the PSTN/PBX side, not WhatsApp.
 */
const createInboundCallContact = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	phoneE164: string,
	occurredAt: string,
	displayName: string | null,
): Promise<ContactRow> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag optional columns / insert shape
	const insertResult = await (admin as any)
		.from("contacts")
		.insert({
			workspace_id: workspaceId,
			phone_e164: phoneE164,
			name: displayName,
			subscriber_status: "subscribed",
			last_inbound_at: occurredAt,
			last_seen_at: occurredAt,
		})
		.select("id, workspace_id, phone_e164")
		.single();

	if (!insertResult.error && insertResult.data) {
		return insertResult.data as ContactRow;
	}

	// Race: another concurrent ingest created the contact between our SELECT
	// and INSERT. Re-fetch instead of throwing — same fashion as
	// upsertInboundContact's 23505 recovery.
	const isDuplicate =
		insertResult.error?.code === "23505" ||
		(typeof insertResult.error?.message === "string" &&
			insertResult.error.message.includes("duplicate"));
	if (isDuplicate) {
		const existing = await loadContactByPhone(admin, workspaceId, phoneE164);
		if (existing) return existing;
	}

	throw new Error(
		`create inbound call contact: ${
			(insertResult.error as { message?: string } | null)?.message ?? "unknown"
		}`,
	);
};

const resolveContactForCall = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	phoneE164: string,
	occurredAt: string,
	customerName: string | null,
): Promise<{ contact: ContactRow; created: boolean }> => {
	const existing = await loadContactByPhone(admin, workspaceId, phoneE164);
	if (existing) {
		// Bump last_seen_at the same way inbound messages do, without rewriting
		// identity fields on a known contact.
		// biome-ignore lint/suspicious/noExplicitAny: last_seen_at may lag generated types
		await (admin as any)
			.from("contacts")
			.update({
				last_inbound_at: occurredAt,
				last_seen_at: occurredAt,
			})
			.eq("id", existing.id)
			.eq("workspace_id", workspaceId);
		return { contact: existing, created: false };
	}

	const created = await createInboundCallContact(
		admin,
		workspaceId,
		phoneE164,
		occurredAt,
		customerName,
	);
	return { contact: created, created: true };
};

const insertCallEventRow = async (
	admin: SupabaseClient<Database>,
	args: {
		readonly workspaceId: string;
		readonly callId: string;
		readonly callerPhone: string;
		readonly contactId: string | null;
		readonly isKnownContact: boolean;
		readonly occurredAt: string;
		readonly agentName: string;
		readonly voicemailTranscript: string | null;
		readonly customerName: string | null;
		readonly pathwayId: string;
		readonly direction: CallDirection;
		readonly rawPayload: Record<string, unknown>;
	},
): Promise<{ row: CallEventRow; reused: boolean }> => {
	const payload: Record<string, unknown> = {
		...args.rawPayload,
		// Keep direction in payload — call_events has no dedicated direction column.
		direction: args.direction,
	};

	const insertResult = await callEventsTable(admin)
		.insert({
			workspace_id: args.workspaceId,
			call_id: args.callId,
			caller_phone: args.callerPhone,
			contact_id: args.contactId,
			missed_at: args.occurredAt,
			agent_name: args.agentName,
			voicemail_transcript: args.voicemailTranscript,
			customer_name: args.customerName,
			is_known_contact: args.isKnownContact,
			pathway_id: args.pathwayId,
			repeat_attempt_count: 0,
			urgency_flag: false,
			raw_payload: payload as Json,
			recovery_status: "received",
		})
		.select(
			"id, workspace_id, call_id, contact_id, is_known_contact, caller_phone",
		)
		.single();

	if (!insertResult.error && insertResult.data) {
		return {
			reused: false,
			row: insertResult.data as CallEventRow,
		};
	}

	const isDuplicate =
		(insertResult.error as { code?: string; message?: string } | null)?.code ===
			"23505" ||
		((insertResult.error as { message?: string } | null)?.message?.includes(
			"duplicate",
		) ??
			false);
	if (!isDuplicate) {
		throw new Error(
			`insert call_events row: ${
				(insertResult.error as { message?: string } | null)?.message ??
				"unknown"
			}`,
		);
	}

	const existing = await loadCallEventByCallId(
		admin,
		args.workspaceId,
		args.callId,
	);
	if (!existing) {
		throw new Error(
			`load existing call_events row after duplicate: not found for call_id=${args.callId}`,
		);
	}
	return { reused: true, row: existing };
};

/**
 * Ingest a single inbound (or outbound-logged) call event.
 *
 * Idempotent on `(workspaceId, callId)`. Safe under provider retries:
 * - one call_events row
 * - at most one newly-created contact
 * - withheld / unparseable phones never create contacts
 * - phone match is scoped to the given workspace (no cross-workspace leakage)
 */
export const ingestInboundCall = async (
	admin: SupabaseClient<Database>,
	input: IngestInboundCallInput,
): Promise<IngestInboundCallResult> => {
	const workspaceId = input.workspaceId?.trim();
	const callId = input.callId?.trim();
	if (!workspaceId) {
		throw new Error("workspaceId is required");
	}
	if (!callId) {
		throw new Error("callId is required");
	}
	const occurredAt = input.occurredAt?.trim();
	if (!occurredAt || Number.isNaN(new Date(occurredAt).getTime())) {
		throw new Error("occurredAt must be a valid ISO timestamp");
	}

	// Fast path: already ingested this call — surface the stored row without
	// creating contacts or rewriting side effects. Guarantees replay does not
	// create a second contact even if the first write is partially observed.
	const existingEvent = await loadCallEventByCallId(admin, workspaceId, callId);
	if (existingEvent) {
		return {
			contactId: existingEvent.contact_id,
			callEventId: existingEvent.id,
			contactCreated: false,
		};
	}

	const usablePhone = resolveUsableCallerPhone(input.callerPhone ?? null);
	// caller_phone is NOT NULL on call_events — persist a stable marker for
	// withheld/unparseable numbers rather than inventing a junk E.164.
	const callerPhoneForRow =
		usablePhone ??
		(typeof input.callerPhone === "string" && input.callerPhone.trim()
			? input.callerPhone.trim().slice(0, 64)
			: "unknown");

	let contactId: string | null = null;
	let contactCreated = false;
	let isKnownContact = false;

	if (usablePhone) {
		const resolved = await resolveContactForCall(
			admin,
			workspaceId,
			usablePhone,
			occurredAt,
			input.customerName?.trim() || null,
		);
		contactId = resolved.contact.id;
		contactCreated = resolved.created;
		// is_known_contact = whether the contact already existed BEFORE this call
		isKnownContact = !resolved.created;
	}

	const { row, reused } = await insertCallEventRow(admin, {
		workspaceId,
		callId,
		callerPhone: callerPhoneForRow,
		contactId,
		isKnownContact,
		occurredAt,
		agentName: input.agentName?.trim() || "",
		voicemailTranscript: input.voicemailTranscript?.trim() || null,
		customerName: input.customerName?.trim() || null,
		pathwayId: input.pathwayId?.trim() || DEFAULT_PATHWAY_ID,
		direction: input.direction ?? "inbound",
		rawPayload: asPayloadObject(input.rawPayload),
	});

	if (reused) {
		// Concurrent retry won the unique constraint — report the stored row.
		// contactCreated stays false because a competing caller owns the create
		// (or no create happened). We deliberately do not claim contactCreated
		// on the loser path so callers never double-process a create side-effect.
		return {
			contactId: row.contact_id,
			callEventId: row.id,
			contactCreated: false,
		};
	}

	return {
		contactId,
		callEventId: row.id,
		contactCreated,
	};
};
