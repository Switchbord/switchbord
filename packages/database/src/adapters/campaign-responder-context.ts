import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Row } from "../../types";
import { extractPayloadRecord } from "./shared";

export const DEFAULT_CAMPAIGN_RESPONDER_ATTRIBUTION_WINDOW_HOURS = 72;

type CampaignResponderMessageRow = Pick<
	Row<"messages">,
	| "body"
	| "channel_id"
	| "contact_id"
	| "conversation_id"
	| "created_at"
	| "direction"
	| "id"
	| "payload"
	| "provider_message_id"
	| "send_mode"
	| "status"
	| "template_name"
	| "workspace_id"
>;

type CampaignResponderCampaignRow = Pick<
	Row<"campaigns">,
	"id" | "metadata" | "name" | "status" | "template_id" | "workspace_id"
> & { readonly channel_id?: string | null };

type CampaignResponderRecipientRow = Pick<
	Row<"campaign_recipients">,
	| "campaign_id"
	| "contact_id"
	| "delivered_at"
	| "id"
	| "message_id"
	| "read_at"
	| "status"
	| "workspace_id"
>;

type CampaignResponderContactRow = Pick<
	Row<"contacts">,
	| "consent_state"
	| "id"
	| "locale"
	| "name"
	| "phone_e164"
	| "subscriber_status"
	| "wa_id"
	| "workspace_id"
>;

type CampaignResponderConversationRow = Pick<
	Row<"conversations">,
	| "channel_id"
	| "contact_id"
	| "id"
	| "needs_human"
	| "queue"
	| "service_window_closes_at"
	| "service_window_state"
	| "status"
	| "workspace_id"
>;

type CampaignResponderTemplateRow = Pick<
	Row<"templates">,
	| "id"
	| "locale"
	| "name"
	| "pretty_name"
	| "preview"
	| "status"
	| "workspace_id"
>;

export type CampaignResponderContextInput = {
	readonly workspaceId: string;
	readonly inboundMessageId: string;
	readonly attributionWindowHours?: number;
};

export type CampaignResponderAttributionEvidence =
	| {
			readonly type: "reply_context";
			readonly providerMessageId: string;
			readonly messageId?: string;
			readonly campaignId?: string;
			readonly campaignRecipientId?: string;
	  }
	| {
			readonly type: "button_payload";
			readonly buttonId?: string;
			readonly campaignId: string;
			readonly campaignRecipientId?: string;
	  }
	| {
			readonly type: "recent_campaign_outbound";
			readonly messageId?: string;
			readonly campaignId?: string;
			readonly campaignRecipientId?: string;
			readonly ambiguous?: boolean;
			readonly candidateCount?: number;
			readonly windowHours: number;
	  }
	| { readonly type: "no_campaign_attribution" }
	| {
			readonly type: "unresolved_campaign_reference";
			readonly source:
				| "reply_context"
				| "button_payload"
				| "recent_campaign_outbound";
			readonly campaignId?: string;
			readonly campaignRecipientId?: string;
			readonly providerMessageId?: string;
	  };

export type CampaignResponderInboundSummary = {
	readonly id: string;
	readonly providerMessageId: string | null;
	readonly conversationId: string;
	readonly contactId: string;
	readonly channelId: string;
	readonly body: string;
	readonly createdAt: string;
	readonly messageType: string | null;
	readonly buttonId: string | null;
};

export type CampaignResponderContactSummary = {
	readonly id: string;
	readonly name: string | null;
	readonly phoneE164: string | null;
	readonly waId: string | null;
	readonly locale: string | null;
	readonly subscriberStatus: string | null;
	readonly consentState: string | null;
};

export type CampaignResponderConversationSummary = {
	readonly id: string;
	readonly channelId: string;
	readonly contactId: string;
	readonly status: string;
	readonly queue: string | null;
	readonly serviceWindowState: string | null;
	readonly serviceWindowClosesAt: string | null;
	readonly needsHuman: boolean;
};

export type CampaignResponderCampaignSummary = {
	readonly id: string;
	readonly name: string;
	readonly status: string;
	readonly slug: string | null;
};

export type CampaignResponderCampaignRecipientSummary = {
	readonly id: string;
	readonly campaignId: string;
	readonly contactId: string;
	readonly messageId: string | null;
	readonly status: string;
	readonly deliveredAt: string | null;
	readonly readAt: string | null;
};

export type CampaignResponderOutboundMessageSummary = {
	readonly id: string;
	readonly providerMessageId: string | null;
	readonly body: string;
	readonly createdAt: string;
	readonly sendMode: string;
	readonly status: string;
	readonly templateName: string | null;
};

export type CampaignResponderTemplateSummary = {
	readonly id: string;
	readonly name: string;
	readonly prettyName: string | null;
	readonly locale: string;
	readonly status: string;
	readonly preview: string;
};

export type CampaignResponderCandidateSummary = {
	readonly campaignId: string;
	readonly campaignRecipientId?: string;
	readonly outboundMessageId?: string;
	readonly providerMessageId?: string | null;
	readonly createdAt?: string;
};

type CampaignResponderContextBase = {
	readonly workspaceId: string;
	readonly inbound: CampaignResponderInboundSummary;
	readonly contact: CampaignResponderContactSummary | null;
	readonly conversation: CampaignResponderConversationSummary | null;
	readonly evidence: readonly CampaignResponderAttributionEvidence[];
	readonly serviceWindowOpen: boolean;
	readonly needsHuman: boolean;
	readonly consentOk: boolean;
};

export type CampaignResponderContextResult = CampaignResponderContextBase &
	(
		| {
				readonly kind: "campaign";
				readonly campaign: CampaignResponderCampaignSummary;
				readonly campaignRecipient: CampaignResponderCampaignRecipientSummary | null;
				readonly outboundMessage: CampaignResponderOutboundMessageSummary | null;
				readonly template: CampaignResponderTemplateSummary | null;
				readonly campaignSlug: string | null;
				readonly candidateCampaigns: readonly CampaignResponderCandidateSummary[];
		  }
		| {
				readonly kind: "ambiguous";
				readonly campaign: null;
				readonly campaignRecipient: null;
				readonly outboundMessage: null;
				readonly template: null;
				readonly campaignSlug: null;
				readonly candidateCampaigns: readonly CampaignResponderCandidateSummary[];
		  }
		| {
				readonly kind: "unsolicited";
				readonly campaign: null;
				readonly campaignRecipient: null;
				readonly outboundMessage: null;
				readonly template: null;
				readonly campaignSlug: null;
				readonly candidateCampaigns: readonly CampaignResponderCandidateSummary[];
		  }
	);

type ResolvedCampaignAttribution = {
	readonly campaign: CampaignResponderCampaignRow;
	readonly recipient: CampaignResponderRecipientRow | null;
	readonly outboundMessage: CampaignResponderMessageRow | null;
	readonly template: CampaignResponderTemplateRow | null;
	readonly campaignSlug: string | null;
};

type CampaignIdentity = {
	readonly campaignId?: string;
	readonly campaignRecipientId?: string;
};

type CampaignCandidate = CampaignIdentity & {
	readonly outboundMessage?: CampaignResponderMessageRow;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const nonEmptyString = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
};

const positiveFiniteNumber = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: undefined;

const addHours = (timestamp: string, hours: number): string =>
	new Date(Date.parse(timestamp) + hours * 60 * 60 * 1000).toISOString();

const extractNestedRecord = (
	record: Record<string, unknown> | null,
	key: string,
): Record<string, unknown> | null => asRecord(record?.[key]);

const extractInboundReplyContextProviderMessageId = (
	payload: Record<string, unknown> | null,
): string | undefined => {
	const context = extractNestedRecord(payload, "context");
	return (
		nonEmptyString(context?.id) ??
		nonEmptyString(context?.message_id) ??
		nonEmptyString(payload?.originProviderMessageId) ??
		nonEmptyString(payload?.replyContextProviderMessageId) ??
		nonEmptyString(payload?.contextProviderMessageId)
	);
};

const extractButtonId = (
	payload: Record<string, unknown> | null,
): string | null => {
	const interactive = extractNestedRecord(payload, "interactive");
	const buttonReply = extractNestedRecord(interactive, "button_reply");
	const listReply = extractNestedRecord(interactive, "list_reply");
	const button = extractNestedRecord(payload, "button");
	return (
		nonEmptyString(payload?.buttonId) ??
		nonEmptyString(payload?.button_id) ??
		nonEmptyString(buttonReply?.id) ??
		nonEmptyString(listReply?.id) ??
		nonEmptyString(button?.payload) ??
		null
	);
};

const extractCampaignIdentity = (
	payload: Record<string, unknown> | null,
): CampaignIdentity => {
	const campaign = extractNestedRecord(payload, "campaign");
	const campaignRecipient = extractNestedRecord(payload, "campaignRecipient");
	const context = extractNestedRecord(payload, "context");
	return {
		campaignId:
			nonEmptyString(payload?.campaignId) ??
			nonEmptyString(payload?.campaign_id) ??
			nonEmptyString(campaign?.id) ??
			nonEmptyString(context?.campaignId) ??
			nonEmptyString(context?.campaign_id),
		campaignRecipientId:
			nonEmptyString(payload?.campaignRecipientId) ??
			nonEmptyString(payload?.campaign_recipient_id) ??
			nonEmptyString(campaignRecipient?.id) ??
			nonEmptyString(context?.campaignRecipientId) ??
			nonEmptyString(context?.campaign_recipient_id),
	};
};

const extractCampaignSlug = (
	campaign: CampaignResponderCampaignRow,
	outboundPayload?: Record<string, unknown> | null,
): string | null => {
	const metadata = extractPayloadRecord(campaign.metadata);
	return (
		nonEmptyString(outboundPayload?.campaignSlug) ??
		nonEmptyString(outboundPayload?.campaign_slug) ??
		nonEmptyString(metadata?.slug) ??
		nonEmptyString(metadata?.campaignSlug) ??
		null
	);
};

const campaignCandidateKey = (candidate: CampaignCandidate): string =>
	`${candidate.campaignId ?? ""}:${candidate.campaignRecipientId ?? ""}`;

const summarizeInbound = (
	message: CampaignResponderMessageRow,
): CampaignResponderInboundSummary => {
	const payload = extractPayloadRecord(message.payload);
	return {
		id: message.id,
		providerMessageId: message.provider_message_id,
		conversationId: message.conversation_id,
		contactId: message.contact_id,
		channelId: message.channel_id,
		body: message.body,
		createdAt: message.created_at,
		messageType: nonEmptyString(payload?.messageType) ?? null,
		buttonId: extractButtonId(payload),
	};
};

const summarizeContact = (
	contact: CampaignResponderContactRow | null,
): CampaignResponderContactSummary | null =>
	contact
		? {
				id: contact.id,
				name: contact.name,
				phoneE164: contact.phone_e164,
				waId: contact.wa_id,
				locale: contact.locale,
				subscriberStatus: contact.subscriber_status,
				consentState: contact.consent_state,
			}
		: null;

const summarizeConversation = (
	conversation: CampaignResponderConversationRow | null,
): CampaignResponderConversationSummary | null =>
	conversation
		? {
				id: conversation.id,
				channelId: conversation.channel_id,
				contactId: conversation.contact_id,
				status: conversation.status,
				queue: conversation.queue,
				serviceWindowState: conversation.service_window_state,
				serviceWindowClosesAt: conversation.service_window_closes_at,
				needsHuman: conversation.needs_human,
			}
		: null;

const summarizeCampaign = (
	campaign: CampaignResponderCampaignRow,
	slug: string | null,
): CampaignResponderCampaignSummary => ({
	id: campaign.id,
	name: campaign.name,
	status: campaign.status,
	slug,
});

const summarizeCampaignRecipient = (
	recipient: CampaignResponderRecipientRow | null,
): CampaignResponderCampaignRecipientSummary | null =>
	recipient
		? {
				id: recipient.id,
				campaignId: recipient.campaign_id,
				contactId: recipient.contact_id,
				messageId: recipient.message_id,
				status: recipient.status,
				deliveredAt: recipient.delivered_at,
				readAt: recipient.read_at,
			}
		: null;

const summarizeOutboundMessage = (
	message: CampaignResponderMessageRow | null,
): CampaignResponderOutboundMessageSummary | null =>
	message
		? {
				id: message.id,
				providerMessageId: message.provider_message_id,
				body: message.body,
				createdAt: message.created_at,
				sendMode: message.send_mode,
				status: message.status,
				templateName: message.template_name,
			}
		: null;

const summarizeTemplate = (
	template: CampaignResponderTemplateRow | null,
): CampaignResponderTemplateSummary | null =>
	template
		? {
				id: template.id,
				name: template.name,
				prettyName: template.pretty_name,
				locale: template.locale,
				status: template.status,
				preview: template.preview,
			}
		: null;

const buildBaseContext = (input: {
	readonly workspaceId: string;
	readonly inbound: CampaignResponderMessageRow;
	readonly contact: CampaignResponderContactRow | null;
	readonly conversation: CampaignResponderConversationRow | null;
	readonly evidence: readonly CampaignResponderAttributionEvidence[];
}): CampaignResponderContextBase => {
	const serviceWindowOpen =
		input.conversation?.service_window_state === "open" ||
		(input.conversation?.service_window_closes_at
			? Date.parse(input.conversation.service_window_closes_at) > Date.now()
			: false);
	const needsHuman = input.conversation?.needs_human ?? false;
	const consentOk =
		input.contact?.consent_state !== "opted_out" &&
		input.contact?.subscriber_status !== "unsubscribed";
	return {
		workspaceId: input.workspaceId,
		inbound: summarizeInbound(input.inbound),
		contact: summarizeContact(input.contact),
		conversation: summarizeConversation(input.conversation),
		evidence: input.evidence,
		serviceWindowOpen,
		needsHuman,
		consentOk,
	};
};

const buildCampaignResult = (
	base: CampaignResponderContextBase,
	resolved: ResolvedCampaignAttribution,
): CampaignResponderContextResult => ({
	...base,
	kind: "campaign",
	campaign: summarizeCampaign(resolved.campaign, resolved.campaignSlug),
	campaignRecipient: summarizeCampaignRecipient(resolved.recipient),
	outboundMessage: summarizeOutboundMessage(resolved.outboundMessage),
	template: summarizeTemplate(resolved.template),
	campaignSlug: resolved.campaignSlug,
	candidateCampaigns: [
		{
			campaignId: resolved.campaign.id,
			...(resolved.recipient?.id
				? { campaignRecipientId: resolved.recipient.id }
				: {}),
			...(resolved.outboundMessage?.id
				? { outboundMessageId: resolved.outboundMessage.id }
				: {}),
			...(resolved.outboundMessage
				? {
						providerMessageId: resolved.outboundMessage.provider_message_id,
						createdAt: resolved.outboundMessage.created_at,
					}
				: {}),
		},
	],
});

const buildUnsolicitedResult = (
	base: CampaignResponderContextBase,
): CampaignResponderContextResult => ({
	...base,
	kind: "unsolicited",
	campaign: null,
	campaignRecipient: null,
	outboundMessage: null,
	template: null,
	campaignSlug: null,
	candidateCampaigns: [],
});

const buildAmbiguousResult = (
	base: CampaignResponderContextBase,
	candidates: readonly CampaignCandidate[],
): CampaignResponderContextResult => ({
	...base,
	kind: "ambiguous",
	campaign: null,
	campaignRecipient: null,
	outboundMessage: null,
	template: null,
	campaignSlug: null,
	candidateCampaigns: candidates.map((candidate) => ({
		campaignId: candidate.campaignId ?? "",
		...(candidate.campaignRecipientId
			? { campaignRecipientId: candidate.campaignRecipientId }
			: {}),
		...(candidate.outboundMessage?.id
			? { outboundMessageId: candidate.outboundMessage.id }
			: {}),
		...(candidate.outboundMessage
			? {
					providerMessageId: candidate.outboundMessage.provider_message_id,
					createdAt: candidate.outboundMessage.created_at,
				}
			: {}),
	})),
});

const loadInboundMessage = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	inboundMessageId: string,
): Promise<CampaignResponderMessageRow | null> => {
	const result = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", inboundMessageId)
		.eq("direction", "inbound")
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load inbound message ${inboundMessageId}: ${result.error.message}`,
		);
	}
	return result.data as CampaignResponderMessageRow | null;
};

const loadContact = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
): Promise<CampaignResponderContactRow | null> => {
	const result = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", contactId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load contact ${contactId}: ${result.error.message}`,
		);
	}
	return result.data as CampaignResponderContactRow | null;
};

const loadConversation = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
): Promise<CampaignResponderConversationRow | null> => {
	const result = await admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", conversationId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load conversation ${conversationId}: ${result.error.message}`,
		);
	}
	return result.data as CampaignResponderConversationRow | null;
};

const loadTemplate = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	templateId: string | null,
): Promise<CampaignResponderTemplateRow | null> => {
	if (!templateId) return null;
	const result = await admin
		.from("templates")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", templateId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load template ${templateId}: ${result.error.message}`,
		);
	}
	return result.data as CampaignResponderTemplateRow | null;
};

const loadCampaign = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignId: string,
): Promise<CampaignResponderCampaignRow | null> => {
	const result = await admin
		.from("campaigns")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", campaignId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load campaign ${campaignId}: ${result.error.message}`,
		);
	}
	return result.data as CampaignResponderCampaignRow | null;
};

const loadRecipientByIdentity = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly campaignId?: string;
		readonly campaignRecipientId?: string;
		readonly contactId?: string;
	},
): Promise<CampaignResponderRecipientRow | null> => {
	let query = admin
		.from("campaign_recipients")
		.select("*")
		.eq("workspace_id", workspaceId);
	if (input.campaignRecipientId) {
		query = query.eq("id", input.campaignRecipientId);
	}
	if (input.campaignId) {
		query = query.eq("campaign_id", input.campaignId);
	}
	if (!input.campaignRecipientId && input.contactId) {
		query = query.eq("contact_id", input.contactId);
	}
	const result = await query.limit(1).maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load campaign recipient: ${result.error.message}`,
		);
	}
	const recipient = result.data as CampaignResponderRecipientRow | null;
	if (
		recipient &&
		input.contactId &&
		recipient.contact_id !== input.contactId
	) {
		return null;
	}
	return recipient;
};

const loadRecipientByMessageId = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	messageId: string,
	contactId?: string,
): Promise<CampaignResponderRecipientRow | null> => {
	const result = await admin
		.from("campaign_recipients")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("message_id", messageId)
		.limit(1)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load campaign recipient by message ${messageId}: ${result.error.message}`,
		);
	}
	const recipient = result.data as CampaignResponderRecipientRow | null;
	if (recipient && contactId && recipient.contact_id !== contactId) return null;
	return recipient;
};

const loadOutboundMessageByProviderId = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	providerMessageId: string,
	inbound: CampaignResponderMessageRow,
): Promise<CampaignResponderMessageRow | null> => {
	const result = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("provider_message_id", providerMessageId)
		.eq("direction", "outbound")
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load reply context message ${providerMessageId}: ${result.error.message}`,
		);
	}
	const message = result.data as CampaignResponderMessageRow | null;
	if (!message) return null;
	if (message.contact_id !== inbound.contact_id) return null;
	return message;
};

const resolveCampaignAttribution = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly identity: CampaignIdentity;
		readonly inbound: CampaignResponderMessageRow;
		readonly outboundMessage?: CampaignResponderMessageRow | null;
	},
): Promise<ResolvedCampaignAttribution | null> => {
	let recipient: CampaignResponderRecipientRow | null = null;
	if (input.identity.campaignRecipientId || input.identity.campaignId) {
		recipient = await loadRecipientByIdentity(admin, workspaceId, {
			...input.identity,
			contactId: input.inbound.contact_id,
		});
	}
	if (!recipient && input.outboundMessage) {
		recipient = await loadRecipientByMessageId(
			admin,
			workspaceId,
			input.outboundMessage.id,
			input.inbound.contact_id,
		);
	}

	const campaignId = input.identity.campaignId ?? recipient?.campaign_id;
	if (!campaignId) return null;

	const campaign = await loadCampaign(admin, workspaceId, campaignId);
	if (!campaign) return null;
	if (recipient && recipient.campaign_id !== campaign.id) return null;

	const outboundPayload = input.outboundMessage
		? extractPayloadRecord(input.outboundMessage.payload)
		: null;
	const template = await loadTemplate(admin, workspaceId, campaign.template_id);
	return {
		campaign,
		recipient,
		outboundMessage: input.outboundMessage ?? null,
		template,
		campaignSlug: extractCampaignSlug(campaign, outboundPayload),
	};
};

const resolveFromReplyContext = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	inbound: CampaignResponderMessageRow,
	payload: Record<string, unknown> | null,
): Promise<{
	readonly evidence: CampaignResponderAttributionEvidence;
	readonly resolved: ResolvedCampaignAttribution | null;
} | null> => {
	const providerMessageId =
		extractInboundReplyContextProviderMessageId(payload);
	if (!providerMessageId) return null;

	const outboundMessage = await loadOutboundMessageByProviderId(
		admin,
		workspaceId,
		providerMessageId,
		inbound,
	);
	if (!outboundMessage) {
		return {
			evidence: {
				type: "unresolved_campaign_reference",
				source: "reply_context",
				providerMessageId,
			},
			resolved: null,
		};
	}

	const identity = extractCampaignIdentity(
		extractPayloadRecord(outboundMessage.payload),
	);
	const resolved = await resolveCampaignAttribution(admin, workspaceId, {
		identity,
		inbound,
		outboundMessage,
	});
	return {
		evidence: resolved
			? {
					type: "reply_context",
					providerMessageId,
					messageId: outboundMessage.id,
					campaignId: resolved.campaign.id,
					...(resolved.recipient?.id
						? { campaignRecipientId: resolved.recipient.id }
						: {}),
				}
			: {
					type: "unresolved_campaign_reference",
					source: "reply_context",
					providerMessageId,
					...identity,
				},
		resolved,
	};
};

const resolveFromInboundCampaignPayload = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	inbound: CampaignResponderMessageRow,
	payload: Record<string, unknown> | null,
): Promise<{
	readonly evidence: CampaignResponderAttributionEvidence;
	readonly resolved: ResolvedCampaignAttribution | null;
} | null> => {
	const identity = extractCampaignIdentity(payload);
	if (!identity.campaignId && !identity.campaignRecipientId) return null;

	const resolved = await resolveCampaignAttribution(admin, workspaceId, {
		identity,
		inbound,
	});
	return {
		evidence: resolved
			? {
					type: "button_payload",
					buttonId: extractButtonId(payload) ?? undefined,
					campaignId: resolved.campaign.id,
					...(resolved.recipient?.id
						? { campaignRecipientId: resolved.recipient.id }
						: {}),
				}
			: {
					type: "unresolved_campaign_reference",
					source: "button_payload",
					...identity,
				},
		resolved,
	};
};

const listRecentCampaignOutboundCandidates = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	inbound: CampaignResponderMessageRow,
	windowHours: number,
): Promise<readonly CampaignCandidate[]> => {
	const windowStart = addHours(inbound.created_at, -windowHours);
	const result = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("conversation_id", inbound.conversation_id)
		.eq("contact_id", inbound.contact_id)
		.eq("direction", "outbound")
		.gte("created_at", windowStart)
		.lte("created_at", inbound.created_at)
		.order("created_at", { ascending: false })
		.limit(25);
	if (result.error) {
		throw new Error(
			`resolve campaign responder context: load recent campaign outbounds: ${result.error.message}`,
		);
	}
	const seen = new Set<string>();
	const candidates: CampaignCandidate[] = [];
	for (const outboundMessage of (result.data ??
		[]) as CampaignResponderMessageRow[]) {
		const identity = extractCampaignIdentity(
			extractPayloadRecord(outboundMessage.payload),
		);
		let campaignId = identity.campaignId;
		let campaignRecipientId = identity.campaignRecipientId;
		if (!campaignId && !campaignRecipientId) {
			const recipient = await loadRecipientByMessageId(
				admin,
				workspaceId,
				outboundMessage.id,
				inbound.contact_id,
			);
			campaignId = recipient?.campaign_id;
			campaignRecipientId = recipient?.id;
		}
		if (!campaignId) continue;
		const candidate: CampaignCandidate = {
			campaignId,
			...(campaignRecipientId ? { campaignRecipientId } : {}),
			outboundMessage,
		};
		const key = campaignCandidateKey(candidate);
		if (seen.has(key)) continue;
		seen.add(key);
		candidates.push(candidate);
	}
	return candidates;
};

const resolveFromRecentCampaignOutbound = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	inbound: CampaignResponderMessageRow,
	windowHours: number,
): Promise<
	| {
			readonly kind: "none";
	  }
	| {
			readonly kind: "resolved";
			readonly evidence: CampaignResponderAttributionEvidence;
			readonly resolved: ResolvedCampaignAttribution;
	  }
	| {
			readonly kind: "ambiguous";
			readonly evidence: CampaignResponderAttributionEvidence;
			readonly candidates: readonly CampaignCandidate[];
	  }
> => {
	const candidates = await listRecentCampaignOutboundCandidates(
		admin,
		workspaceId,
		inbound,
		windowHours,
	);
	if (candidates.length === 0) return { kind: "none" };
	if (candidates.length > 1) {
		return {
			kind: "ambiguous",
			evidence: {
				type: "recent_campaign_outbound",
				ambiguous: true,
				candidateCount: candidates.length,
				windowHours,
			},
			candidates,
		};
	}

	const candidate = candidates[0];
	const resolved = candidate
		? await resolveCampaignAttribution(admin, workspaceId, {
				identity: candidate,
				inbound,
				outboundMessage: candidate.outboundMessage,
			})
		: null;
	if (!candidate || !resolved) return { kind: "none" };
	return {
		kind: "resolved",
		evidence: {
			type: "recent_campaign_outbound",
			messageId: candidate.outboundMessage?.id,
			campaignId: resolved.campaign.id,
			...(resolved.recipient?.id
				? { campaignRecipientId: resolved.recipient.id }
				: {}),
			windowHours,
		},
		resolved,
	};
};

export const resolveCampaignResponderContextInSupabase = async (
	admin: SupabaseClient<Database>,
	input: CampaignResponderContextInput,
): Promise<CampaignResponderContextResult> => {
	const workspaceId = input.workspaceId;
	const attributionWindowHours =
		positiveFiniteNumber(input.attributionWindowHours) ??
		DEFAULT_CAMPAIGN_RESPONDER_ATTRIBUTION_WINDOW_HOURS;
	const inbound = await loadInboundMessage(
		admin,
		input.workspaceId,
		input.inboundMessageId,
	);
	if (!inbound) {
		throw new Error(
			`resolve campaign responder context: inbound message ${input.inboundMessageId} not found in workspace ${input.workspaceId}`,
		);
	}

	const [contact, conversation] = await Promise.all([
		loadContact(admin, input.workspaceId, inbound.contact_id),
		loadConversation(admin, input.workspaceId, inbound.conversation_id),
	]);
	const payload = extractPayloadRecord(inbound.payload);

	const replyContextAttribution = await resolveFromReplyContext(
		admin,
		input.workspaceId,
		inbound,
		payload,
	);
	if (replyContextAttribution) {
		const base = buildBaseContext({
			workspaceId,
			inbound,
			contact,
			conversation,
			evidence: [replyContextAttribution.evidence],
		});
		return replyContextAttribution.resolved
			? buildCampaignResult(base, replyContextAttribution.resolved)
			: buildUnsolicitedResult(base);
	}

	const inboundPayloadAttribution = await resolveFromInboundCampaignPayload(
		admin,
		input.workspaceId,
		inbound,
		payload,
	);
	if (inboundPayloadAttribution) {
		const base = buildBaseContext({
			workspaceId,
			inbound,
			contact,
			conversation,
			evidence: [inboundPayloadAttribution.evidence],
		});
		return inboundPayloadAttribution.resolved
			? buildCampaignResult(base, inboundPayloadAttribution.resolved)
			: buildUnsolicitedResult(base);
	}

	const recentAttribution = await resolveFromRecentCampaignOutbound(
		admin,
		input.workspaceId,
		inbound,
		attributionWindowHours,
	);
	if (recentAttribution.kind === "resolved") {
		const base = buildBaseContext({
			workspaceId,
			inbound,
			contact,
			conversation,
			evidence: [recentAttribution.evidence],
		});
		return buildCampaignResult(base, recentAttribution.resolved);
	}
	if (recentAttribution.kind === "ambiguous") {
		const base = buildBaseContext({
			workspaceId,
			inbound,
			contact,
			conversation,
			evidence: [recentAttribution.evidence],
		});
		return buildAmbiguousResult(base, recentAttribution.candidates);
	}

	return buildUnsolicitedResult(
		buildBaseContext({
			workspaceId,
			inbound,
			contact,
			conversation,
			evidence: [{ type: "no_campaign_attribution" }],
		}),
	);
};
