import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { OUTBOX_PRIORITY } from "../outbox-priorities";
import type { MetaCapiEventName } from "./meta-capi-bindings";
import { resolveMetaCapiBindingForChannel } from "./meta-capi-bindings";
import {
	buildMetaCapiEventId,
	queueMetaCapiEventInSupabase,
} from "./meta-capi-events";
import {
	isOutboxDoorbellEnabled,
	OUTBOX_DOORBELL_JOB_COLUMNS,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";

export interface CtwaAttributionForCapi {
	readonly id: string;
	readonly workspaceId: string;
	readonly channelId: string;
	readonly contactId: string | null;
	readonly conversationId: string | null;
	readonly ctwaClid: string | null;
	readonly waId: string | null;
	readonly firstSeenAt: string;
}

export type CapiQueueResult =
	| {
			readonly queued: true;
			readonly eventId: string;
			readonly ledgerId: string;
	  }
	| { readonly queued: false; readonly reason: string };

export interface QuoteRequestedCapiInput {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly conversationId: string;
	readonly attributionId?: string | null;
	readonly reservationTravioId: string;
	readonly occurredAt: string;
	readonly priceGross?: number | null;
	readonly currency?: string | null;
	readonly destination?: string | null;
}

export interface PurchaseCapiInput {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly conversationId: string;
	readonly attributionId?: string | null;
	readonly reservationTravioId: string;
	readonly reservationNumber?: string | null;
	readonly status: number;
	readonly occurredAt: string;
	readonly confirmationTimestamp?: string | null;
	readonly statusChangedAt?: string | null;
	readonly bookingDate?: string | null;
	readonly margin?: number | null;
	readonly priceGross?: number | null;
	readonly currency?: string | null;
	readonly destination?: string | null;
	readonly paxCount?: number | null;
}

type AttributionRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly channel_id: string | null;
	readonly contact_id: string | null;
	readonly conversation_id: string | null;
	readonly ctwa_clid: string | null;
	readonly wa_id: string | null;
	readonly first_seen_at: string;
};

type ContactRow = {
	readonly id: string;
	readonly phone_e164?: string | null;
	readonly wa_id?: string | null;
	readonly subscriber_status?: string | null;
	readonly consent_state?: string | null;
	readonly deleted_at?: string | null;
};

const sha256 = (value: string): string =>
	createHash("sha256").update(value).digest("hex");

const normalizeHashInput = (
	value: string | null | undefined,
): string | null => {
	const normalized = value?.trim().toLowerCase().replace(/\s+/g, "");
	return normalized && normalized.length > 0 ? normalized : null;
};

const hashIfPresent = (value: string | null | undefined): string | null => {
	const normalized = normalizeHashInput(value);
	return normalized ? sha256(normalized) : null;
};

const finiteNumber = (value: number | null | undefined): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const nonEmpty = (value: string | null | undefined): string | undefined => {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : undefined;
};

const mapAttribution = (row: AttributionRow): CtwaAttributionForCapi | null => {
	if (!row.channel_id) return null;
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		channelId: row.channel_id,
		contactId: row.contact_id,
		conversationId: row.conversation_id,
		ctwaClid: row.ctwa_clid,
		waId: row.wa_id,
		firstSeenAt: row.first_seen_at,
	};
};

export async function findBestCtwaAttributionForContact(
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly conversationId?: string | null;
		readonly attributionId?: string | null;
	},
): Promise<CtwaAttributionForCapi | null> {
	if (!input.attributionId && !input.conversationId) {
		throw new Error("ctwa_attribution_scope_required");
	}
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	let query = (admin as any)
		.from("conversation_attributions")
		.select(
			"id, workspace_id, channel_id, contact_id, conversation_id, ctwa_clid, wa_id, first_seen_at",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("contact_id", input.contactId)
		.eq("source_type", "ad");
	if (input.attributionId) {
		query = query.eq("id", input.attributionId);
	} else {
		query = query.eq("conversation_id", input.conversationId);
	}
	const result = await query
		.order("first_seen_at", { ascending: true })
		.limit(1)
		.maybeSingle();
	if (result.error) {
		throw new Error(`find CTWA attribution for CAPI: ${result.error.message}`);
	}
	return result.data ? mapAttribution(result.data as AttributionRow) : null;
}

const readContact = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly contactId: string },
): Promise<ContactRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: tolerant for generated type drift around contact identifiers.
	const result = await (admin as any)
		.from("contacts")
		.select(
			"id, phone_e164, wa_id, subscriber_status, consent_state, deleted_at",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.contactId)
		.maybeSingle();
	if (result.error)
		throw new Error(`read contact for CAPI: ${result.error.message}`);
	return (result.data as ContactRow | null) ?? null;
};

const contactSuppressionReason = (
	contact: ContactRow | null,
): string | null => {
	if (!contact) return null;
	if (contact.deleted_at) return "contact_deleted";
	if (contact.consent_state === "opted_out") return "contact_opted_out";
	if (
		contact.subscriber_status === "unsubscribed" ||
		contact.subscriber_status === "blocked"
	) {
		return `contact_${contact.subscriber_status}`;
	}
	return null;
};

const buildUserData = (
	attribution: CtwaAttributionForCapi,
	contact: ContactRow | null,
	pageId: string | null,
): Record<string, unknown> => {
	const phoneHash = hashIfPresent(contact?.phone_e164 ?? attribution.waId);
	return {
		ctwa_clid: attribution.ctwaClid ?? undefined,
		page_id: pageId ?? undefined,
		ph: phoneHash ?? undefined,
		external_id: attribution.contactId
			? sha256(attribution.contactId)
			: undefined,
	};
};

const upsertDispatchJob = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly eventId: string;
	},
) => {
	const doorbell = isOutboxDoorbellEnabled();
	// biome-ignore lint/suspicious/noExplicitAny: outbox payload typed as Json and job_type is open-ended.
	const result = await (admin as any)
		.from("outbox_jobs")
		.upsert(
			{
				workspace_id: input.workspaceId,
				channel_id: input.channelId,
				job_type: "meta.capi.dispatch",
				status: "pending",
				priority: OUTBOX_PRIORITY.META_CAPI_DISPATCH,
				scheduled_at: new Date().toISOString(),
				attempt_count: 0,
				max_attempts: 5,
				dedupe_key: `meta.capi.dispatch:${input.eventId}`,
				payload: { eventId: input.eventId } as Json,
			},
			{ onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true },
		)
		// BORD-1091: the doorbell needs the row; flag-off request unchanged.
		.select(doorbell ? OUTBOX_DOORBELL_JOB_COLUMNS : "id");
	if (result.error) {
		throw new Error(`queue meta capi dispatch: ${result.error.message}`);
	}
	if (doorbell) await ringOutboxDoorbellsForRows(result.data);
};

const queueReservationEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly conversationId: string;
		readonly attributionId?: string | null;
		readonly eventName: MetaCapiEventName;
		readonly eventTime: string;
		readonly eventId: string;
		readonly customData: Record<string, unknown>;
	},
): Promise<CapiQueueResult> => {
	const attribution = await findBestCtwaAttributionForContact(admin, input);
	if (!attribution)
		return { queued: false, reason: "ctwa_attribution_not_found" };
	const binding = await resolveMetaCapiBindingForChannel(admin, {
		workspaceId: input.workspaceId,
		channelId: attribution.channelId,
	});
	if (!binding)
		return { queued: false, reason: "meta_capi_binding_not_enabled" };
	if (!binding.allowedEventNames.includes(input.eventName)) {
		return { queued: false, reason: "meta_capi_event_not_allowed" };
	}
	const contact = await readContact(admin, input);
	const suppressionReason = contactSuppressionReason(contact);
	const result = await queueMetaCapiEventInSupabase(admin, {
		workspaceId: input.workspaceId,
		channelId: attribution.channelId,
		contactId: attribution.contactId,
		conversationId: attribution.conversationId,
		attributionId: attribution.id,
		datasetId: binding.datasetId,
		eventName: input.eventName,
		eventTime: input.eventTime,
		eventId: input.eventId,
		userData: suppressionReason
			? {}
			: buildUserData(attribution, contact, binding.pageId),
		customData: input.customData,
		suppressedReason: suppressionReason,
	});
	if (suppressionReason) return { queued: false, reason: suppressionReason };
	if (result.inserted) {
		await upsertDispatchJob(admin, {
			workspaceId: input.workspaceId,
			channelId: attribution.channelId,
			eventId: input.eventId,
		});
	}
	return { queued: true, eventId: input.eventId, ledgerId: result.id };
};

export async function queueQuoteRequestedCapiEvent(
	admin: SupabaseClient<Database>,
	input: QuoteRequestedCapiInput,
): Promise<CapiQueueResult> {
	const attribution = await findBestCtwaAttributionForContact(admin, input);
	if (!attribution)
		return { queued: false, reason: "ctwa_attribution_not_found" };
	return queueReservationEvent(admin, {
		workspaceId: input.workspaceId,
		contactId: input.contactId,
		conversationId: input.conversationId,
		attributionId: input.attributionId,
		eventName: "QuoteRequested",
		eventTime: input.occurredAt,
		eventId: buildMetaCapiEventId({
			eventName: "QuoteRequested",
			workspaceId: input.workspaceId,
			reservationTravioId: input.reservationTravioId,
			attributionId: attribution.id,
		}),
		customData: {
			currency: nonEmpty(input.currency) ?? "EUR",
			value: finiteNumber(input.priceGross),
			content_name: nonEmpty(input.destination),
			reservation_travio_id: input.reservationTravioId,
		},
	});
}

export async function queuePurchaseCapiEvent(
	admin: SupabaseClient<Database>,
	input: PurchaseCapiInput,
): Promise<CapiQueueResult> {
	if (input.status !== 3) {
		return { queued: false, reason: "reservation_not_confirmed" };
	}
	const attribution = await findBestCtwaAttributionForContact(admin, input);
	if (!attribution)
		return { queued: false, reason: "ctwa_attribution_not_found" };
	const confirmationTimestamp =
		nonEmpty(input.confirmationTimestamp) ??
		nonEmpty(input.statusChangedAt) ??
		nonEmpty(input.bookingDate) ??
		input.occurredAt;
	const value = finiteNumber(input.margin) ?? finiteNumber(input.priceGross);
	return queueReservationEvent(admin, {
		workspaceId: input.workspaceId,
		contactId: input.contactId,
		conversationId: input.conversationId,
		attributionId: input.attributionId,
		eventName: "Purchase",
		eventTime: confirmationTimestamp,
		eventId: buildMetaCapiEventId({
			eventName: "Purchase",
			workspaceId: input.workspaceId,
			reservationTravioId: input.reservationTravioId,
			confirmationTimestamp,
		}),
		customData: {
			currency: nonEmpty(input.currency) ?? "EUR",
			value,
			reservation_travio_id: input.reservationTravioId,
			reservation_number: nonEmpty(input.reservationNumber),
			destination: nonEmpty(input.destination),
			status: 3,
			pax_count: finiteNumber(input.paxCount),
		},
	});
}
