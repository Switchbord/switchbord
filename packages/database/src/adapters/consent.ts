import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";

// ─── CONSENT domain ───

export type ConsentEventType =
	| "opted_in"
	| "opted_out"
	| "reconfirmed"
	| "expired";

export type ConsentEventSource =
	| "keyword"
	| "api"
	| "import"
	| "ui"
	| "inbound_message"
	| "campaign_button"
	| "override";

export type ConsentStateValue = "unknown" | "opted_in" | "opted_out";

export interface ConsentEventRecord {
	readonly id: string;
	readonly workspaceId: string;
	readonly contactId: string;
	readonly channelId: string | null;
	readonly eventType: ConsentEventType;
	readonly source: ConsentEventSource;
	readonly actor: string | null;
	readonly metadata: Record<string, unknown>;
	readonly createdAt: string;
}

export const mapConsentEventRow = (row: {
	id: string;
	workspace_id: string;
	contact_id: string;
	channel_id: string | null;
	event_type: string;
	source: string;
	actor: string | null;
	metadata: Json;
	created_at: string;
}): ConsentEventRecord => ({
	id: row.id,
	workspaceId: row.workspace_id,
	contactId: row.contact_id,
	channelId: row.channel_id,
	eventType: row.event_type as ConsentEventType,
	source: row.source as ConsentEventSource,
	actor: row.actor,
	metadata:
		row.metadata &&
		typeof row.metadata === "object" &&
		!Array.isArray(row.metadata)
			? (row.metadata as Record<string, unknown>)
			: {},
	createdAt: row.created_at,
});

export const recordConsentEventInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly channelId?: string | null;
		readonly eventType: ConsentEventType;
		readonly source: ConsentEventSource;
		readonly actor?: string | null;
		readonly metadata?: Record<string, unknown>;
	},
): Promise<ConsentEventRecord> => {
	const row = {
		workspace_id: input.workspaceId,
		contact_id: input.contactId,
		channel_id: input.channelId ?? null,
		event_type: input.eventType,
		source: input.source,
		actor: input.actor ?? null,
		metadata: (input.metadata ?? {}) as Json,
	};

	// biome-ignore lint/suspicious/noExplicitAny: consent_events not yet in generated types
	const result = await (admin as any)
		.from("consent_events")
		.insert(row)
		.select("*")
		.single();

	if (result.error) {
		throw new Error(`insert consent_event: ${result.error.message}`);
	}

	return mapConsentEventRow(result.data);
};

export const getConsentStateInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
	},
): Promise<ConsentStateValue> => {
	// biome-ignore lint/suspicious/noExplicitAny: consent_state column not yet in generated types
	const result = await (admin as any)
		.from("contacts")
		.select("consent_state")
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.contactId)
		.maybeSingle();

	if (result.error) {
		throw new Error(`getConsentState: ${result.error.message}`);
	}
	const value = result.data?.consent_state;
	if (value === "opted_in" || value === "opted_out") return value;
	return "unknown";
};

export const listConsentHistoryInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly limit?: number;
	},
): Promise<readonly ConsentEventRecord[]> => {
	const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
	// biome-ignore lint/suspicious/noExplicitAny: consent_events not yet in generated types
	const result = await (admin as any)
		.from("consent_events")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("contact_id", input.contactId)
		.order("created_at", { ascending: false })
		.limit(limit);

	if (result.error) {
		throw new Error(`listConsentHistory: ${result.error.message}`);
	}
	// biome-ignore lint/suspicious/noExplicitAny: row is loosely typed due to (admin as any)
	return ((result.data ?? []) as any[]).map(mapConsentEventRow);
};

export interface ConsentOverrideResult {
	readonly status: "applied" | "blocked" | "contact_not_found";
	readonly event?: ConsentEventRecord;
	readonly previousConsentState: ConsentStateValue;
}

/**
 * Operator-initiated opt-out override.
 *
 * Delegates to the transactional public.apply_consent_override RPC so the
 * override consent_event insert (which flips contacts.consent_state to
 * 'opted_in' via the apply_consent_event trigger) and the legacy
 * subscriber_status re-sync commit or roll back together. The RPC refuses
 * hard-'blocked' contacts — an inbox override only clears a soft opt-out, it
 * must not silently re-enable a hard block.
 *
 * Returns status:
 *   - "applied"           — consent restored to opted_in; subscriber_status synced.
 *   - "blocked"           — contact is hard-blocked; no change made.
 *   - "contact_not_found" — no such contact in this workspace.
 */
export const recordConsentOverrideInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly channelId?: string | null;
		/** auth.users.id of the operator performing the override. */
		readonly overriddenBy: string;
		/** Display name / email of the operator, for the audit metadata. */
		readonly overriddenByName?: string | null;
		/** Optional operator-supplied reason. */
		readonly reason?: string | null;
	},
): Promise<ConsentOverrideResult> => {
	// biome-ignore lint/suspicious/noExplicitAny: apply_consent_override RPC not yet in generated types
	const result = await (admin as any).rpc("apply_consent_override", {
		p_workspace_id: input.workspaceId,
		p_contact_id: input.contactId,
		p_channel_id: input.channelId ?? null,
		p_overridden_by: input.overriddenBy,
		p_overridden_by_name: input.overriddenByName ?? null,
		p_reason: input.reason ?? null,
	});

	if (result.error) {
		throw new Error(`apply_consent_override: ${result.error.message}`);
	}

	const payload = (result.data ?? {}) as {
		ok?: boolean;
		reason?: string;
		event_id?: string;
		previous_consent_state?: string;
	};
	const previousConsentState: ConsentStateValue =
		payload.previous_consent_state === "opted_in" ||
		payload.previous_consent_state === "opted_out"
			? payload.previous_consent_state
			: "unknown";

	if (!payload.ok) {
		return {
			status:
				payload.reason === "contact_blocked" ? "blocked" : "contact_not_found",
			previousConsentState,
		};
	}

	return {
		status: "applied",
		event: payload.event_id
			? {
					id: payload.event_id,
					workspaceId: input.workspaceId,
					contactId: input.contactId,
					channelId: input.channelId ?? null,
					eventType: "opted_in",
					source: "override",
					actor: input.overriddenBy,
					metadata: {},
					createdAt: new Date().toISOString(),
				}
			: undefined,
		previousConsentState,
	};
};
