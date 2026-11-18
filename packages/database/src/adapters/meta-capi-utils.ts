import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { OUTBOX_PRIORITY } from "../outbox-priorities";
import type { MetaCapiEventName } from "./meta-capi-bindings";
import { queueMetaCapiEventInSupabase } from "./meta-capi-events";
import {
	isOutboxDoorbellEnabled,
	OUTBOX_DOORBELL_JOB_COLUMNS,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";

export type MetaCapiQueueResult =
	| {
			readonly queued: true;
			readonly eventId: string;
			readonly ledgerId: string;
	  }
	| { readonly queued: false; readonly reason: string };

export type MetaCapiContactRow = {
	readonly id: string;
	readonly phone_e164?: string | null;
	readonly wa_id?: string | null;
	readonly subscriber_status?: string | null;
	readonly consent_state?: string | null;
	readonly deleted_at?: string | null;
};

export const sha256 = (value: string): string =>
	createHash("sha256").update(value).digest("hex");

const normalizeHashInput = (
	value: string | null | undefined,
): string | null => {
	const normalized = value?.trim().toLowerCase().replace(/\s+/g, "");
	return normalized && normalized.length > 0 ? normalized : null;
};

export const hashIfPresent = (
	value: string | null | undefined,
): string | null => {
	const normalized = normalizeHashInput(value);
	return normalized ? sha256(normalized) : null;
};

export const readMetaCapiContact = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly contactId: string },
): Promise<MetaCapiContactRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: tolerant for generated type drift around contact identifiers.
	const result = await (admin as any)
		.from("contacts")
		.select(
			"id, phone_e164, wa_id, subscriber_status, consent_state, deleted_at",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.contactId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read contact for CAPI: ${result.error.message}`);
	}
	return (result.data as MetaCapiContactRow | null) ?? null;
};

export const metaCapiContactSuppressionReason = (
	contact: MetaCapiContactRow | null,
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

export const upsertMetaCapiDispatchJob = async (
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

export const queuePreparedMetaCapiEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly contactId: string | null;
		readonly conversationId: string | null;
		readonly attributionId: string | null;
		readonly datasetId: string;
		readonly eventName: MetaCapiEventName;
		readonly eventTime: string;
		readonly eventId: string;
		readonly userData: Record<string, unknown>;
		readonly customData: Record<string, unknown>;
		readonly suppressedReason?: string | null;
	},
): Promise<MetaCapiQueueResult> => {
	const result = await queueMetaCapiEventInSupabase(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
		contactId: input.contactId,
		conversationId: input.conversationId,
		attributionId: input.attributionId,
		datasetId: input.datasetId,
		eventName: input.eventName,
		eventTime: input.eventTime,
		eventId: input.eventId,
		userData: input.suppressedReason ? {} : input.userData,
		customData: input.customData,
		suppressedReason: input.suppressedReason,
	});
	if (input.suppressedReason) {
		return { queued: false, reason: input.suppressedReason };
	}
	if (result.inserted) {
		await upsertMetaCapiDispatchJob(admin, {
			workspaceId: input.workspaceId,
			channelId: input.channelId,
			eventId: input.eventId,
		});
	}
	return { queued: true, eventId: input.eventId, ledgerId: result.id };
};
