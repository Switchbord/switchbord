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
	readonly event: ConsentEventRecord;
	readonly previousConsentState: ConsentStateValue;
}

/**
 * Operator-initiated opt-out override.
 *
 * Records an `opted_in` consent_event with source `override`, capturing the
 * acting operator (actor + metadata.overriddenBy/overriddenByName), an optional
 * free-text reason, and the previous consent state for the audit trail. The
 * existing apply_consent_event() trigger flips contacts.consent_state to
 * 'opted_in'; we additionally re-sync the legacy contacts.subscriber_status to
 * 'subscribed' because validateSendEligibility() still rejects on the legacy
 * unsubscribed/blocked values.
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
	const previousConsentState = await getConsentStateInSupabase(admin, {
		workspaceId: input.workspaceId,
		contactId: input.contactId,
	});

	const reason =
		typeof input.reason === "string" && input.reason.trim()
			? input.reason.trim().slice(0, 1000)
			: null;

	const event = await recordConsentEventInSupabase(admin, {
		workspaceId: input.workspaceId,
		contactId: input.contactId,
		channelId: input.channelId ?? null,
		eventType: "opted_in",
		source: "override",
		actor: input.overriddenBy,
		metadata: {
			overriddenBy: input.overriddenBy,
			...(input.overriddenByName
				? { overriddenByName: input.overriddenByName }
				: {}),
			...(reason ? { reason } : {}),
			previousConsentState,
		},
	});

	// Keep the legacy subscriber_status in sync so the send-eligibility gate,
	// which still reads the old field, no longer suppresses this contact.
	// biome-ignore lint/suspicious/noExplicitAny: subscriber_status update via admin client
	const statusUpdate = await (admin as any)
		.from("contacts")
		.update({ subscriber_status: "subscribed" })
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.contactId);
	if (statusUpdate.error) {
		throw new Error(
			`sync subscriber_status after consent override: ${statusUpdate.error.message}`,
		);
	}

	return { event, previousConsentState };
};
