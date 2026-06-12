import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { resolveMetaCapiBindingForChannel } from "./meta-capi-bindings";
import { buildMetaCapiEventId } from "./meta-capi-events";
import {
	hashIfPresent,
	metaCapiContactSuppressionReason,
	queuePreparedMetaCapiEvent,
	readMetaCapiContact,
	sha256,
} from "./meta-capi-utils";

export type LeadCapiQueueResult =
	| {
			readonly queued: true;
			readonly eventId: string;
			readonly ledgerId: string;
	  }
	| { readonly queued: false; readonly reason: string };

export interface QueueLeadCapiEventInput {
	readonly workspaceId: string;
	readonly channelId: string | null;
	readonly contactId: string;
	readonly conversationId: string;
	readonly attributionId: string;
	readonly ctwaClid?: string | null;
	readonly waId?: string | null;
	readonly eventTime: string;
}

export async function queueLeadCapiEventForAttribution(
	admin: SupabaseClient<Database>,
	input: QueueLeadCapiEventInput,
): Promise<LeadCapiQueueResult> {
	if (!input.channelId)
		return { queued: false, reason: "ctwa_channel_missing" };
	const binding = await resolveMetaCapiBindingForChannel(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
	});
	if (!binding)
		return { queued: false, reason: "meta_capi_binding_not_enabled" };
	if (!binding.allowedEventNames.includes("Lead")) {
		return { queued: false, reason: "meta_capi_event_not_allowed" };
	}
	const contact = await readMetaCapiContact(admin, input);
	const suppressionReason = metaCapiContactSuppressionReason(contact);
	const phoneHash = hashIfPresent(
		contact?.phone_e164 ?? contact?.wa_id ?? input.waId,
	);
	const eventId = buildMetaCapiEventId({
		eventName: "Lead",
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
		attributionId: input.attributionId,
	});
	return queuePreparedMetaCapiEvent(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
		contactId: input.contactId,
		conversationId: input.conversationId,
		attributionId: input.attributionId,
		datasetId: binding.datasetId,
		eventName: "Lead",
		eventTime: input.eventTime,
		eventId,
		userData: {
			ctwa_clid: input.ctwaClid ?? undefined,
			page_id: binding.pageId ?? undefined,
			ph: phoneHash ?? undefined,
			external_id: sha256(input.contactId),
		},
		customData: {},
		suppressedReason: suppressionReason,
	});
}
