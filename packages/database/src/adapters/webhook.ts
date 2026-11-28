import {
	isRobotPausedAt,
	type OutboxJob,
	PROACTIVE_DRAFT_JOB_TYPE,
	type WebhookDelivery,
} from "@repo/domain";
import {
	detectConsentKeyword,
	downloadMetaMedia,
	extractMetaWebhookSignals,
	type NormalizedWebhookAccountAlert,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, Json, RecordWebhookEventInput, Row } from "../../types";
// BORD-203: Broadcast publish helpers for realtime events
import { broadcastEvent } from "../broadcast";
import {
	CONVERSATION_UPDATED,
	MESSAGE_RECEIVED,
	MESSAGE_STATUS_UPDATED,
} from "../broadcast-events";
import { classifyAndTagMessage } from "../classifier";
import { OUTBOX_PRIORITY } from "../outbox-priorities";
import {
	isWebhookEarlyBroadcastEnabled,
	isWebhookEffectLedgerEnabled,
	resolveWebhookStageTimingLogMode,
} from "../pipeline-flags";
import { createStageTimer, type StageTimer } from "../stage-timer";
import { readWorkspaceSecret } from "../vault-store";
import { executeCampaignResponseRouteInSupabase } from "./campaigns";
import { recordConsentEventInSupabase } from "./consent";
import { upsertInboundContact } from "./contacts";
import {
	addLabelToConversation,
	getOrCreateConversationLabel,
} from "./conversation-labels";
import { readConversationActionColumns } from "./conversations";
import { redactFlowResponseForStorage } from "./flow-response-redaction";
import {
	getGbAgentWorkspaceSettingsFromSupabase,
	queueProactiveDraftInSupabase,
	replaceProactiveDraftInSupabase,
	resolveProactiveContinuationTriggerReason,
	resolveProactiveTriggerReason,
} from "./gb-agent-settings";
import type { JourneyRunWaitSnapshot } from "./journey-engine";
// BORD-311: journey engine — imported lazily via inline require to avoid circular deps at module load
// The functions are invoked below after inbound message processing.
import { uploadIncomingMedia } from "./media";
import { toClientMediaUrl } from "./message-media-url";
import {
	type AppliedProviderStatusUpdate,
	applyProviderStatusUpdate,
	ensureChannelForSignal,
	findOrCreateConversation,
	insertAuditLog,
	insertMessageEvent,
	queueOutboxJobInSupabase,
	recordInboundReactionInSupabase,
	upsertInboundMessage,
} from "./messages";
import {
	linkWabaMmAdAccount,
	markWabaMmApiOnboarded,
} from "./mm-api-activation";
import {
	isOutboxDoorbellEnabled,
	OUTBOX_DOORBELL_JOB_COLUMNS,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";
import {
	expectData,
	extractPayloadRecord,
	mapWebhookRow,
	nowIso,
} from "./shared";
import {
	DOMAIN_EVENT_FIELDS,
	handleDomainWebhookField,
} from "./webhook-domain";
import {
	buildInboundEffectsMarker,
	type InboundEffectGate,
	resolveInboundEffectGate,
} from "./webhook-inbound-effects";
import { readPinnedPhoneRouting } from "./webhook-routing";
// BORD-297: centralised template field handlers (message_template_*, template_category_*)
import { processTemplateFieldChangesInSupabase } from "./webhook-templates";
import {
	recordWhatsappFlowEventInSupabase,
	updateWhatsappFlowLifecycleStatusInSupabase,
} from "./whatsapp-flows";
import { resolveWorkspaceContext } from "./workspaces";

// ---------------------------------------------------------------------------
// BORD-430: journey wait resume helpers
// ---------------------------------------------------------------------------

const normalizeInboundButtonId = (buttonId?: string | null): string | null => {
	if (typeof buttonId !== "string") return null;
	const trimmed = buttonId.trim();
	return trimmed.length > 0 ? trimmed : null;
};

const readRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const extractInboundButtonId = (
	messageType: string,
	raw: Record<string, unknown>,
): string | null => {
	if (messageType === "button") {
		return normalizeInboundButtonId(
			readRecord(raw.button)?.payload as string | null,
		);
	}

	if (messageType !== "interactive") return null;
	const interactive = readRecord(raw.interactive);
	const buttonReply = readRecord(interactive?.button_reply);
	const listReply = readRecord(interactive?.list_reply);
	return normalizeInboundButtonId(
		(buttonReply?.id as string | null) ?? (listReply?.id as string | null),
	);
};

const extractInboundReplyContextMessageId = (
	raw: Record<string, unknown>,
): string | null => {
	const context = readRecord(raw.context);
	return normalizeInboundButtonId(context?.id as string | null);
};

// Temporary generated-type-lag shim for archive columns until `archived_at` and
// `closed_at` are present in TablesUpdate<"conversations"> and the Supabase
// query builder type.
type ConversationArchiveMutationResult = {
	readonly error: { readonly message: string } | null;
};

type ConversationArchiveUpdate = {
	readonly archived_at?: string | null;
	readonly closed_at?: string | null;
};

type ConversationArchiveFilter = {
	eq(
		column: "id" | "workspace_id" | "contact_id",
		value: string,
	): ConversationArchiveFilter;
	is(
		column: "archived_at",
		value: null,
	): Promise<ConversationArchiveMutationResult>;
	not(
		column: "archived_at",
		operator: "is",
		value: null,
	): Promise<ConversationArchiveMutationResult>;
};

type ConversationArchiveMutationClient = SupabaseClient<Database> & {
	from(table: "conversations"): {
		update(values: ConversationArchiveUpdate): ConversationArchiveFilter;
	};
};

type ScopedInboundMessageBroadcastPayload = {
	readonly webhookEventId: string;
	readonly conversationId: string;
	readonly messageId: string;
	readonly id: string;
	readonly providerMessageId: string;
	readonly direction: "inbound";
	readonly body: string;
	readonly createdAt: string;
	readonly authorLabel: string;
	readonly status: string;
	readonly messageType?: string | null;
	readonly unsupported?: {
		readonly type?: string;
		readonly code?: number;
		readonly details?: string;
	} | null;
	readonly mediaType?: string | null;
	readonly mediaUrl?: string | null;
	readonly mediaMimeType?: string | null;
	readonly mediaCaption?: string | null;
	readonly mediaFilename?: string | null;
	readonly mediaSizeBytes?: number | null;
	readonly reactionTargetProviderMessageId?: string | null;
	readonly reactionEmoji?: string | null;
	readonly quotedProviderMessageId?: string | null;
	readonly replyKind?: string | null;
	readonly interactiveReplyId?: string | null;
	readonly interactiveReplyTitle?: string | null;
	readonly interactiveReplyDescription?: string | null;
};

type ScopedStatusBroadcastPayload = AppliedProviderStatusUpdate & {
	readonly webhookEventId: string;
};

export const buildScopedInboundMessagePayload = (
	webhookEventId: string,
	message: Row<"messages">,
): ScopedInboundMessageBroadcastPayload => {
	const providerMessageId = message.provider_message_id;
	const rawMessage = message as Row<"messages"> & Record<string, unknown>;
	const payload = extractPayloadRecord(message.payload) ?? {};
	const reaction =
		payload.reaction &&
		typeof payload.reaction === "object" &&
		!Array.isArray(payload.reaction)
			? (payload.reaction as Record<string, unknown>)
			: null;
	return {
		webhookEventId,
		conversationId: message.conversation_id,
		messageId: message.id,
		id: message.id,
		providerMessageId: providerMessageId ?? "",
		direction: "inbound",
		body: message.body,
		createdAt: message.created_at,
		authorLabel: message.author_label,
		status: message.status,
		messageType:
			typeof payload.messageType === "string" ? payload.messageType : null,
		unsupported:
			payload.unsupported &&
			typeof payload.unsupported === "object" &&
			!Array.isArray(payload.unsupported)
				? (payload.unsupported as {
						readonly type?: string;
						readonly code?: number;
						readonly details?: string;
					})
				: null,
		mediaType:
			typeof rawMessage.media_type === "string" ? rawMessage.media_type : null,
		// BORD-1109: the same client-facing URL as the HTTP mapper
		// (mapMessageRow), so new inbound media renders before the HTTP refresh
		// with STORAGE_PRIVATE_MEDIA=true. Flag off: the stored media_url.
		mediaUrl: toClientMediaUrl(
			typeof rawMessage.media_url === "string" ? rawMessage.media_url : null,
			typeof rawMessage.media_s3_key === "string"
				? rawMessage.media_s3_key
				: null,
		),
		mediaMimeType:
			typeof rawMessage.media_mime_type === "string"
				? rawMessage.media_mime_type
				: null,
		mediaCaption:
			typeof rawMessage.media_caption === "string"
				? rawMessage.media_caption
				: null,
		mediaFilename:
			typeof rawMessage.media_filename === "string"
				? rawMessage.media_filename
				: null,
		mediaSizeBytes:
			typeof rawMessage.media_size_bytes === "number"
				? rawMessage.media_size_bytes
				: null,
		reactionTargetProviderMessageId:
			typeof reaction?.targetProviderMessageId === "string"
				? reaction.targetProviderMessageId
				: null,
		reactionEmoji: typeof reaction?.emoji === "string" ? reaction.emoji : null,
		quotedProviderMessageId:
			typeof payload.quotedProviderMessageId === "string"
				? payload.quotedProviderMessageId
				: null,
		replyKind: typeof payload.replyKind === "string" ? payload.replyKind : null,
		interactiveReplyId:
			typeof payload.buttonId === "string" ? payload.buttonId : null,
		interactiveReplyTitle:
			typeof payload.buttonTitle === "string" ? payload.buttonTitle : null,
		interactiveReplyDescription:
			typeof payload.buttonDescription === "string"
				? payload.buttonDescription
				: null,
	};
};

const buildScopedStatusPayload = (
	webhookEventId: string,
	status: AppliedProviderStatusUpdate,
): ScopedStatusBroadcastPayload => ({
	webhookEventId,
	...status,
});

const asConversationArchiveMutationClient = (
	admin: SupabaseClient<Database>,
): ConversationArchiveMutationClient =>
	admin as unknown as ConversationArchiveMutationClient;

const extractMetaFlowIdFromFlowReply = (
	raw: Record<string, unknown>,
): string | null => {
	const interactive = readRecord(raw.interactive);
	const nfmReply = readRecord(interactive?.nfm_reply);
	return normalizeInboundButtonId(
		(nfmReply?.flow_id as string | null) ??
			(nfmReply?.flow_id_str as string | null) ??
			(nfmReply?.id as string | null),
	);
};

const normalizeWaitSnapshot = (
	wait: Record<string, unknown>,
): JourneyRunWaitSnapshot => ({
	id: String(wait.id),
	journey_run_id: String(wait.journey_run_id),
	contact_id: typeof wait.contact_id === "string" ? wait.contact_id : null,
	channel_id: typeof wait.channel_id === "string" ? wait.channel_id : null,
	wait_node_id: String(wait.wait_node_id),
	resume_node_id: String(wait.resume_node_id),
	expected_type:
		typeof wait.expected_type === "string" ? wait.expected_type : "any",
	expires_at: typeof wait.expires_at === "string" ? wait.expires_at : null,
});

/** `queueOutboxJobInSupabase` / insert hit the (workspace_id, dedupe_key) key. */
const isDuplicateOutboxJobError = (error: unknown): boolean => {
	const message =
		error instanceof Error
			? error.message
			: typeof (error as { message?: unknown } | null)?.message === "string"
				? String((error as { message: string }).message)
				: "";
	const code = (error as { code?: unknown } | null)?.code;
	return (
		code === "23505" ||
		/duplicate key value violates unique constraint/i.test(message)
	);
};

/**
 * BORD-1093 review B3: consent_events has no unique key, so re-running an
 * inbound effect group (crash before the ledger flush, the same job running
 * twice, a replay) would add a second identical row. Skip the insert when a
 * row for the same contact, event type, source and inbound provider message
 * already exists. Fails open (inserts) when the check errors: a STOP must
 * never be lost. Truly concurrent double runs can still race; a real unique
 * key needs a migration.
 */
const recordInboundConsentEventOnce = async (
	admin: SupabaseClient<Database>,
	input: Parameters<typeof recordConsentEventInSupabase>[1],
): Promise<void> => {
	const providerMessageId = input.metadata?.providerMessageId;
	if (typeof providerMessageId === "string" && providerMessageId.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: consent_events not yet in generated types
		const existing = await (admin as any)
			.from("consent_events")
			.select("id")
			.eq("workspace_id", input.workspaceId)
			.eq("contact_id", input.contactId)
			.eq("event_type", input.eventType)
			.eq("source", input.source)
			.eq("metadata->>providerMessageId", providerMessageId)
			.limit(1);
		if (!existing.error && (existing.data ?? []).length > 0) {
			return;
		}
		if (existing.error) {
			console.warn(
				`[processStoredWebhookEvent] consent re-run check failed, recording anyway: ${existing.error.message}`,
			);
		}
	}
	await recordConsentEventInSupabase(admin, input);
};

export const queueJourneyResumeForInboundReply = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		contactId: string;
		buttonId?: string | null;
		replyText?: string | null;
		replyType?: "button" | "text" | "flow" | "any" | null;
		flowToken?: string | null;
		flowResponse?: Record<string, unknown> | null;
		inboundMessageId: string;
		campaignId?: string | null;
		campaignRecipientId?: string | null;
		channelId?: string | null;
	},
): Promise<boolean> => {
	const buttonId = normalizeInboundButtonId(input.buttonId);
	const hasText =
		typeof input.replyText === "string" && input.replyText.trim().length > 0;
	const replyType =
		input.replyType ?? (buttonId ? "button" : hasText ? "text" : "any");
	const resumePayloadType = replyType;
	const isFlowReply = replyType === "flow";

	// biome-ignore lint/suspicious/noExplicitAny: journey_run_waits not in generated types
	const waitResult = await (admin as any)
		.from("journey_run_waits")
		.select(
			"id, journey_run_id, workspace_id, contact_id, channel_id, wait_node_id, resume_node_id, expected_type, expires_at",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("contact_id", input.contactId)
		.gt("expires_at", new Date().toISOString())
		.order("created_at", { ascending: true })
		.limit(1)
		.maybeSingle();

	if (waitResult.error || !waitResult.data) {
		return false;
	}

	const wait = normalizeWaitSnapshot(
		waitResult.data as Record<string, unknown>,
	);
	if (
		input.channelId &&
		wait.channel_id &&
		wait.channel_id !== input.channelId
	) {
		return false;
	}
	if (isFlowReply) {
		if (wait.expected_type !== "flow" && wait.expected_type !== "any") {
			return false;
		}
	} else if (wait.expected_type === "flow") {
		return false;
	} else {
		if (wait.expected_type === "button" && !buttonId) return false;
		if (wait.expected_type === "text" && !hasText) return false;
	}

	await queueOutboxJobInSupabase(
		admin,
		{
			channelId: input.channelId ?? wait.channel_id ?? null,
			jobType: "journey.resume",
			dedupeKey: `journey.resume:${wait.id}`,
			payload: {
				journeyRunWaitId: wait.id,
				wait,
				buttonId,
				text: input.replyText ?? null,
				replyType: resumePayloadType,
				flowToken: input.flowToken ?? null,
				flowResponse: input.flowResponse ?? null,
				messageId: input.inboundMessageId,
				campaignId: input.campaignId ?? null,
				campaignRecipientId: input.campaignRecipientId ?? null,
			} as Json,
		},
		input.workspaceId,
	);

	return true;
};

const safeSha256Hex = async (
	value: string | undefined,
): Promise<string | null> => {
	if (!value) return null;
	const { createHash } = await import("node:crypto");
	return createHash("sha256").update(value).digest("hex");
};

const isMetaReferralAttributionSource = (
	sourceType: string | null | undefined,
): sourceType is "ad" | "post" => sourceType === "ad" || sourceType === "post";

/**
 * A referral object can arrive on an inbound message with NO attributable
 * `source_type` (Meta sometimes sends only a `source_url` such as a
 * `https://fb.me/...` click-through link, with no `source_type`/`source_id`).
 * These are genuine Meta entry-point arrivals — the thread came from a Meta
 * link — but they carry too little structured signal to justify a
 * `conversation_attributions` row (we do not fabricate ad/post attribution
 * we cannot stand behind). We still want operators to SEE that the
 * conversation originated from Meta, so any present referral object (with an
 * attributable source OR just a `source_url`/other referral field) is treated
 * as a Meta-label signal. Attribution-row creation stays gated on
 * `isMetaReferralAttributionSource` (ad/post) only.
 * @internal Exported for unit tests.
 */
export const hasMetaReferralSignal = (
	referral:
		| import("@repo/whatsapp").NormalizedWebhookMessage["referral"]
		| null
		| undefined,
): boolean => {
	if (!referral) return false;
	if (isMetaReferralAttributionSource(referral.sourceType)) return true;
	// URL-only or otherwise non-attributable referral: still a Meta arrival.
	return Boolean(
		referral.sourceUrl ||
			referral.sourceId ||
			referral.headline ||
			referral.body,
	);
};

const isMetaStatusOnlyReferralConversionSource = (
	sourceType: string | null | undefined,
): sourceType is "referral_conversion" => sourceType === "referral_conversion";

/**
 * BORD-405 review fix: validate the referral image URL against Meta's CDN
 * hostnames before persisting it. The CTWA referral payload is operator-
 * controlled by Meta (we trust their HMAC), but a future payload format
 * change or a spoofed/malicious webhook delivery could embed an arbitrary
 * URL that operators' browsers then GET (tracking pixels, fingerprinting,
 * referer leakage). Drop anything that isn't a Meta/Facebook CDN host.
 */
const META_CDN_HOST_RE =
	/^https:\/\/(?:[a-z0-9-]+\.)*(?:fbcdn\.net|cdninstagram\.com|fbsbx\.com)(?:\/|$)/i;
/** @internal Exported for unit tests; allowlist guard for CTWA referral images. */
export const safeMetaImageUrl = (
	value: string | null | undefined,
): string | null => {
	if (!value || typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return META_CDN_HOST_RE.test(trimmed) ? trimmed : null;
};

type MetaConversationAttributionReferral = NonNullable<
	import("@repo/whatsapp").NormalizedWebhookMessage["referral"]
>;

type MetaStatusOnlyReferralConversion = {
	readonly sourceType: "referral_conversion";
	readonly sourceId: string;
	readonly headline: string;
	readonly raw: Record<string, unknown>;
};

type StatusOnlyReferralConversionInput = {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly conversationId: string;
	readonly fallbackMessageId: string;
	readonly status: import("@repo/whatsapp").NormalizedWebhookStatus;
	readonly occurredAt: string;
};

const hasMessageReferralPayload = (row: Row<"messages"> | null): boolean => {
	if (!row) return false;
	const payload = extractPayloadRecord(row.payload);
	return Boolean(
		readRecord(payload?.ctwaReferral) ?? readRecord(payload?.referral),
	);
};

const findExistingMetaAttributionForConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
	},
): Promise<string | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const result = await (admin as any)
		.from("conversation_attributions")
		.select("id, source_type")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("provider", "meta_whatsapp_cloud")
		.in("source_type", ["ad", "post", "referral_conversion"])
		.limit(1)
		.maybeSingle();
	if (result.error) {
		throw new Error(`load existing meta attribution: ${result.error.message}`);
	}
	return typeof result.data?.id === "string" ? result.data.id : null;
};

const findInboundMessagesForConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
	},
): Promise<Row<"messages">[]> => {
	const result = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("direction", "inbound")
		.order("created_at", { ascending: true })
		.limit(1000);
	if (result.error) {
		throw new Error(`load inbound messages: ${result.error.message}`);
	}
	return (result.data ?? []) as Row<"messages">[];
};

const recordCtwaAttributionInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly contactId: string;
		readonly messageId: string;
		readonly channelId?: string | null;
		readonly waId?: string | null;
		readonly firstSeenAt: string;
		readonly referral:
			| MetaConversationAttributionReferral
			| MetaStatusOnlyReferralConversion;
	},
): Promise<string | null> => {
	const body = "body" in input.referral ? input.referral.body : undefined;
	const adBodyPreview = body ? body.slice(0, 500) : null;
	const adBodyHash = await safeSha256Hex(body);
	const isStatusOnlyReferral = isMetaStatusOnlyReferralConversionSource(
		input.referral.sourceType,
	);
	const referralRaw =
		input.referral.raw && typeof input.referral.raw === "object"
			? input.referral.raw
			: {};
	const urlParams =
		"urlParams" in input.referral ? input.referral.urlParams : {};
	const utm = "utm" in input.referral ? input.referral.utm : {};
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const result = await (admin as any)
		.from("conversation_attributions")
		.upsert(
			[
				{
					workspace_id: input.workspaceId,
					conversation_id: input.conversationId,
					contact_id: input.contactId,
					first_message_id: input.messageId,
					channel_id: input.channelId ?? null,
					wa_id: input.waId ?? null,
					provider: "meta_whatsapp_cloud",
					source_type: input.referral.sourceType ?? null,
					source_id: input.referral.sourceId ?? null,
					ctwa_clid:
						"ctwaClid" in input.referral
							? (input.referral.ctwaClid ?? null)
							: null,
					source_url:
						"sourceUrl" in input.referral
							? (input.referral.sourceUrl ?? null)
							: null,
					headline: input.referral.headline ?? null,
					media_type:
						"mediaType" in input.referral
							? (input.referral.mediaType ?? null)
							: null,
					ad_body_hash: adBodyHash,
					ad_body_preview: adBodyPreview,
					image_url:
						"imageUrl" in input.referral
							? safeMetaImageUrl(input.referral.imageUrl)
							: null,
					welcome_message_text:
						"welcomeMessageText" in input.referral
							? (input.referral.welcomeMessageText ?? null)
							: null,
					url_params: urlParams as Json,
					utm_source: utm.source ?? null,
					utm_medium: utm.medium ?? null,
					utm_campaign: utm.campaign ?? null,
					utm_content: utm.content ?? null,
					utm_term: utm.term ?? null,
					fbclid:
						"fbclid" in input.referral ? (input.referral.fbclid ?? null) : null,
					raw_referral: referralRaw as Json,
					...(isStatusOnlyReferral
						? {
								enrichment_status: "unavailable",
								enrichment_attempted_at: new Date().toISOString(),
								enrichment_error:
									"status_only_referral_conversion_no_message_referral",
							}
						: {}),
					first_seen_at: input.firstSeenAt,
					last_seen_at: input.firstSeenAt,
					updated_at: new Date().toISOString(),
				},
			],
			{
				onConflict:
					"workspace_id,conversation_id,provider,source_id,first_message_id",
			},
		)
		.select("id")
		.maybeSingle();
	if (result.error) {
		throw new Error(`record ctwa attribution: ${result.error.message}`);
	}
	return (result.data?.id as string | undefined) ?? null;
};

const ensureMetaConversationLabel = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
	},
) => {
	const label = await getOrCreateConversationLabel(
		admin,
		input.workspaceId,
		"meta",
		"#1877F2",
	);
	await addLabelToConversation(
		admin,
		input.workspaceId,
		input.conversationId,
		label.id,
	);
};

const buildStatusOnlyReferralConversion = (
	status: import("@repo/whatsapp").NormalizedWebhookStatus,
): MetaStatusOnlyReferralConversion | null => {
	if (
		!isMetaStatusOnlyReferralConversionSource(status.conversationOriginType)
	) {
		return null;
	}
	const sourceId = status.conversationId ?? status.providerMessageId;
	return {
		sourceType: "referral_conversion",
		sourceId,
		headline: "Meta referral conversion",
		raw: {
			source_type: "referral_conversion",
			source_id: sourceId,
			whatsapp_conversation_id: status.conversationId ?? null,
			provider_message_id: status.providerMessageId,
			status: status.status,
			origin_type: status.conversationOriginType,
			raw_status: status.raw,
		},
	};
};

const recordStatusOnlyReferralConversionInSupabase = async (
	admin: SupabaseClient<Database>,
	input: StatusOnlyReferralConversionInput,
) => {
	const referral = buildStatusOnlyReferralConversion(input.status);
	if (!referral) return null;
	const existingAttributionId =
		await findExistingMetaAttributionForConversation(admin, {
			workspaceId: input.workspaceId,
			conversationId: input.conversationId,
		});
	if (existingAttributionId) {
		return null;
	}
	const inboundMessages = await findInboundMessagesForConversation(admin, {
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
	});
	if (inboundMessages.some(hasMessageReferralPayload)) {
		return null;
	}
	const firstInbound = inboundMessages[0] ?? null;
	const attributionId = await recordCtwaAttributionInSupabase(admin, {
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
		contactId: input.contactId,
		messageId: firstInbound?.id ?? input.fallbackMessageId,
		firstSeenAt: firstInbound?.created_at ?? input.occurredAt,
		referral,
	});
	await ensureMetaConversationLabel(admin, {
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
	});
	return attributionId;
};

// ---------------------------------------------------------------------------
// BORD-342: inbound media pipeline
// ---------------------------------------------------------------------------

const MEDIA_TYPES = new Set(["image", "video", "audio", "document", "sticker"]);

interface ResolvedInboundMedia {
	readonly mediaType: string;
	readonly mediaUrl: string | null;
	readonly mediaS3Key: string | null;
	readonly mediaMimeType: string | null;
	readonly mediaSha256: string | null;
	readonly mediaCaption: string | null;
	readonly mediaFilename: string | null;
	readonly mediaSizeBytes: number | null;
}

/**
 * BORD-342: for an inbound webhook message that references a media asset,
 * download the binary from Meta's CDN and re-host it in our bucket.
 *
 * Best-effort: on any failure, returns a partial record with the media type +
 * caption/filename (so the UI still renders a sensible bubble) but null
 * url/key so callers know the binary isn't available. Never throws —
 * callers must NOT lose the message row because the media download failed.
 */
const resolveInboundMedia = async (
	workspaceId: string,
	providerMessageId: string,
	messageType: string,
	raw: Record<string, unknown>,
	mediaHint?: import("@repo/whatsapp").NormalizedWebhookMessageMedia,
): Promise<ResolvedInboundMedia | null> => {
	if (!MEDIA_TYPES.has(messageType)) {
		return null;
	}

	// Meta puts the media object under a key matching the message type,
	// e.g. `raw.image = { id, mime_type, sha256, caption? }`. Prefer the
	// normalized mediaHint when available so the pipeline is resilient to
	// webhook payload shape drift and still renders a typed placeholder.
	const mediaObj = raw[messageType];
	const media =
		mediaObj && typeof mediaObj === "object" && !Array.isArray(mediaObj)
			? (mediaObj as Record<string, unknown>)
			: null;
	const metaMediaId =
		mediaHint?.id ?? (typeof media?.id === "string" ? media.id : null);
	const declaredMimeType =
		mediaHint?.mimeType ??
		(typeof media?.mime_type === "string" ? media.mime_type : null);
	const declaredSha256 =
		mediaHint?.sha256 ??
		(typeof media?.sha256 === "string" ? media.sha256 : null);
	const caption =
		mediaHint?.caption ??
		(typeof media?.caption === "string" ? media.caption : null);
	const filename =
		mediaHint?.filename ??
		(typeof media?.filename === "string" ? media.filename : null);

	// Partial fallback if download fails — we still want the type + caption.
	const partial: ResolvedInboundMedia = {
		mediaType: messageType,
		mediaUrl: null,
		mediaS3Key: null,
		mediaMimeType: declaredMimeType,
		mediaSha256: declaredSha256,
		mediaCaption: caption,
		mediaFilename: filename,
		mediaSizeBytes: null,
	};

	if (!metaMediaId) {
		return partial;
	}

	try {
		const env = keys();
		const accessToken = await readWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN,
		});
		if (!accessToken) {
			console.warn(
				`[inbound-media] no meta access token for workspace ${workspaceId} — skipping download for ${providerMessageId}`,
			);
			return partial;
		}

		const downloaded = await downloadMetaMedia(metaMediaId, accessToken);
		const upload = await uploadIncomingMedia({
			workspaceId,
			messageId: providerMessageId,
			buffer: downloaded.buffer,
			mimeType: downloaded.mimeType,
			sha256: downloaded.sha256,
		});

		return {
			mediaType: messageType,
			mediaUrl: upload.publicUrl,
			mediaS3Key: `${upload.bucket}/${upload.s3Key}`,
			mediaMimeType: downloaded.mimeType,
			mediaSha256: downloaded.sha256 ?? declaredSha256,
			mediaCaption: caption,
			mediaFilename: filename,
			mediaSizeBytes:
				downloaded.fileSize ?? downloaded.buffer.byteLength ?? null,
		};
	} catch (error) {
		console.warn(
			`[inbound-media] failed to persist media for ${providerMessageId} (type=${messageType}): ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		return partial;
	}
};

/**
 * BORD-414: WhatsApp "unsupported" messages (Cloud API error 131051) arrive
 * with an empty body and an `errors` array describing why the content cannot
 * be delivered. Meta also supplies the original provider subtype under
 * `unsupported.type` (for example `video_note`). Preserve all three fields so
 * the inbox can identify what the customer sent instead of showing only a
 * generic error.
 *
 * @internal Exported for unit tests.
 */
export const extractUnsupportedMessageInfo = (
	messageType: string,
	raw: Record<string, unknown>,
):
	| {
			readonly type?: string;
			readonly code?: number;
			readonly details?: string;
	  }
	| undefined => {
	if (messageType !== "unsupported") return undefined;
	const unsupported =
		raw.unsupported &&
		typeof raw.unsupported === "object" &&
		!Array.isArray(raw.unsupported)
			? (raw.unsupported as Record<string, unknown>)
			: null;
	const typeCandidate =
		typeof unsupported?.type === "string" ? unsupported.type.trim() : "";
	// Provider subtypes are documented as lowercase snake_case. Fail closed on
	// malformed or unexpectedly large strings before they reach operator UI,
	// realtime payloads, caches, and exports.
	const type = /^[a-z0-9_]{1,64}$/.test(typeCandidate)
		? typeCandidate
		: undefined;
	const errors = Array.isArray(raw.errors) ? raw.errors : [];
	const first = errors[0];
	const record =
		first && typeof first === "object" && !Array.isArray(first)
			? (first as Record<string, unknown>)
			: null;
	const code = typeof record?.code === "number" ? record.code : undefined;
	const errorData =
		record?.error_data &&
		typeof record.error_data === "object" &&
		!Array.isArray(record.error_data)
			? (record.error_data as Record<string, unknown>)
			: null;
	// Cloud API v16+ nests the human-readable reason under `error_data.details`;
	// older payloads carried a top-level `details`. Support both.
	const details =
		typeof errorData?.details === "string"
			? errorData.details
			: typeof record?.details === "string"
				? record.details
				: undefined;
	return { type, code, details };
};

// ─── WEBHOOK domain ───

export const buildAccountAlertDedupeKey = (
	webhookEventId: string,
	alert: NormalizedWebhookAccountAlert,
) =>
	[
		webhookEventId,
		alert.alertCode ?? "unknown_code",
		alert.alertType ?? "unknown_type",
		alert.timestamp,
	].join(":");

export const upsertAccountAlertInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly existingChannelId?: string | null;
		readonly webhookEventId: string;
		readonly alert: NormalizedWebhookAccountAlert;
	},
) => {
	const channelId = await ensureChannelForSignal(admin, input.workspaceId, {
		phoneNumberId: input.alert.phoneNumberId,
		displayPhoneNumber: input.alert.displayPhoneNumber,
		wabaId: input.alert.wabaId,
		existingChannelId: input.existingChannelId,
	});
	const dedupeKey = buildAccountAlertDedupeKey(
		input.webhookEventId,
		input.alert,
	);
	const timestamp = Number.isNaN(Date.parse(input.alert.timestamp))
		? nowIso()
		: new Date(input.alert.timestamp).toISOString();

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const upsertResult = await (admin as any)
		.from("account_alerts")
		.upsert(
			{
				workspace_id: input.workspaceId,
				channel_id: channelId,
				webhook_event_id: input.webhookEventId,
				waba_id: input.alert.wabaId ?? null,
				phone_number_id: input.alert.phoneNumberId ?? null,
				alert_code: input.alert.alertCode ?? null,
				alert_type: input.alert.alertType ?? null,
				alert_severity: input.alert.alertSeverity ?? null,
				alert_status: input.alert.alertStatus ?? null,
				alert_timestamp: timestamp,
				dedupe_key: dedupeKey,
				payload: input.alert.raw,
			},
			{ onConflict: "workspace_id,dedupe_key" },
		)
		.select("*")
		.single();

	return expectData(
		upsertResult.data,
		upsertResult.error,
		"upsert account alert",
	);
};

export const markWebhookEventProcessing = async (
	admin: SupabaseClient<Database>,
	webhookEventId: string,
	input: {
		readonly status: Row<"webhook_events">["processing_status"];
		readonly lastError?: string | null;
	},
) => {
	const result = await admin
		.from("webhook_events")
		.update({
			processing_status: input.status,
			last_error: input.lastError ?? null,
			processed_at: input.status === "processed" ? nowIso() : null,
			dead_letter_at: input.status === "dead_letter" ? nowIso() : null,
		})
		.eq("id", webhookEventId);

	if (result.error) {
		throw new Error(`update webhook event processing: ${result.error.message}`);
	}
};

/**
 * What webhook ingest reads back from `webhook_events`: the stored routing
 * (workspace, channel) plus the fields recordWebhookEventInSupabase,
 * mapWebhookRow (shared.ts) and ingestMetaWebhookInSupabase return. Not
 * raw_body, request_headers or signature_header: nothing on this path reads
 * them back, and raw_body alone is as large as the delivery.
 */
export const WEBHOOK_EVENT_RETURN_COLUMNS =
	"id, workspace_id, channel_id, source, direction, topic, delivery_id, dedupe_key, signature_valid, processing_status, attempt_count, last_error, received_at, processed_at, payload" as const;

export type WebhookEventReturnRow = Pick<
	Row<"webhook_events">,
	| "id"
	| "workspace_id"
	| "channel_id"
	| "source"
	| "direction"
	| "topic"
	| "delivery_id"
	| "dedupe_key"
	| "signature_valid"
	| "processing_status"
	| "attempt_count"
	| "last_error"
	| "received_at"
	| "processed_at"
	| "payload"
>;

export const findExistingWebhookEvent = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<WebhookEventReturnRow | null> => {
	if (input.deliveryId) {
		const byDelivery = await admin
			.from("webhook_events")
			.select(WEBHOOK_EVENT_RETURN_COLUMNS)
			.eq("source", input.source)
			.eq("delivery_id", input.deliveryId)
			.maybeSingle();

		if (byDelivery.error) {
			throw new Error(
				`load webhook by delivery id: ${byDelivery.error.message}`,
			);
		}

		if (byDelivery.data) {
			return byDelivery.data;
		}
	}

	if (input.dedupeKey) {
		const byDedupe = await admin
			.from("webhook_events")
			.select(WEBHOOK_EVENT_RETURN_COLUMNS)
			.eq("dedupe_key", input.dedupeKey)
			.maybeSingle();

		if (byDedupe.error) {
			throw new Error(`load webhook by dedupe key: ${byDedupe.error.message}`);
		}

		if (byDedupe.data) {
			return byDedupe.data;
		}
	}

	return null;
};

export const recordWebhookDeliveryInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly source?: string;
		readonly direction?: WebhookDelivery["direction"];
		readonly topic?: string;
		readonly deliveryId?: string;
		readonly dedupeKey?: string;
		readonly signatureValid?: boolean;
		readonly processingStatus?: WebhookDelivery["processingStatus"];
		readonly attemptCount?: number;
		readonly lastError?: string;
		readonly payload?: Record<string, unknown> | null;
	},
): Promise<WebhookDelivery> => {
	const row = await recordWebhookEventRowInSupabase(admin, {
		source: input.source ?? "meta",
		direction: input.direction ?? "inbound",
		topic: input.topic,
		deliveryId: input.deliveryId,
		dedupeKey: input.dedupeKey,
		signatureValid: input.signatureValid ?? false,
		processingStatus: input.processingStatus,
		attemptCount: input.attemptCount,
		lastError: input.lastError,
		payload: (input.payload ?? {}) as Json,
	});

	return mapWebhookRow(row);
};

const WABA_ROUTING_UNRESOLVED =
	"recordWebhookEventRow: workspaceId could not be resolved for WABA webhook routing";
const PHONE_ROUTING_UNRESOLVED =
	"recordWebhookEventRow: workspaceId could not be resolved (no workspaceId or phoneNumberId routing found)";
const PINNED_ROUTING_MISMATCH =
	"routes to a different workspace than the verified one";

type PinnedChannelRow = {
	readonly workspace_id?: string;
	readonly id?: string;
};

/**
 * BORD-1131: phone routing for a Meta webhook pinned to its verified
 * workspace. The phone's routing row, or else its active Meta channels, must
 * be in the pinned workspace; a phone routed elsewhere throws. A phone unknown
 * everywhere throws in hosted mode, as on the unpinned path.
 */
const resolvePinnedPhoneChannelId = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly phoneNumberId: string },
): Promise<string | undefined> => {
	// The same rule API ingest checks every phone id with (readPinnedPhoneRouting).
	const routing = await readPinnedPhoneRouting(admin, input);
	if (routing.kind === "owned") {
		return routing.channelId;
	}
	if (routing.kind === "foreign") {
		throw new Error(
			`recordWebhookEventRow: phone_number_id ${PINNED_ROUTING_MISMATCH}`,
		);
	}
	// Unknown everywhere: as on the unpinned path, only a self-hosted
	// (single-tenant) install stores it; hosted fails closed.
	if (keys().SELF_HOSTED === "true") {
		return undefined;
	}
	throw new Error(PHONE_ROUTING_UNRESOLVED);
};

/**
 * BORD-1131: channel for a Meta webhook whose workspace is already verified
 * (the workspace whose signing secret matched). Applies the same routing as
 * the unpinned path, but never re-resolves to another workspace: when the
 * payload's WABA or phone routes elsewhere (or the WABA is shared) it throws,
 * so ingest answers 503 and nothing is stored or processed. A batch can carry
 * both (a messages change plus a template-lifecycle change): then both must
 * route inside the pinned workspace, and the WABA's channel is used.
 */
const resolvePinnedWebhookChannelId = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly wabaId?: string;
		readonly phoneNumberId?: string;
	},
): Promise<string | undefined> => {
	let wabaChannelId: string | undefined;
	if (input.wabaId) {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const channels = await (admin as any)
			.from("channels")
			.select("workspace_id, id")
			.eq("waba_id", input.wabaId)
			.eq("provider", "meta_whatsapp_cloud")
			.eq("is_active", true)
			.order("created_at", { ascending: false });
		if (channels.error) {
			throw new Error(
				`${WABA_ROUTING_UNRESOLVED}: ${channels.error.message ?? "lookup failed"}`,
			);
		}
		const rows = (channels.data ?? []) as PinnedChannelRow[];
		const workspaceIds = new Set(
			rows.map((row) => row.workspace_id).filter(Boolean),
		);
		// A WABA shared by several workspaces is never processed (unchanged).
		if (workspaceIds.size !== 1) {
			throw new Error(WABA_ROUTING_UNRESOLVED);
		}
		if (!workspaceIds.has(input.workspaceId)) {
			throw new Error(
				`${WABA_ROUTING_UNRESOLVED}: WABA ${PINNED_ROUTING_MISMATCH}`,
			);
		}
		wabaChannelId = rows.find(
			(row) => row.workspace_id === input.workspaceId,
		)?.id;
	}
	if (!input.phoneNumberId) {
		return wabaChannelId;
	}
	// The phone must route inside the pinned workspace even when a WABA is
	// present: a WABA check alone would let a batch carry a foreign phone.
	const phoneChannelId = await resolvePinnedPhoneChannelId(admin, {
		workspaceId: input.workspaceId,
		phoneNumberId: input.phoneNumberId,
	});
	return input.wabaId ? wabaChannelId : phoneChannelId;
};

export const recordWebhookEventRowInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<WebhookEventReturnRow> => {
	const existing = await findExistingWebhookEvent(admin, input);
	if (existing) {
		return existing;
	}

	// BORD-157: Route to correct workspace via phone_number_id lookup
	let resolvedWorkspaceId = input.workspaceId;
	let resolvedChannelId = input.channelId;
	let wabaRoutingAttempted = false;
	if (input.workspaceId && (input.wabaId || input.phoneNumberId)) {
		// BORD-1131: Meta webhook ingest passes the workspace whose signing
		// secret verified the delivery. Route only inside it.
		const pinnedChannelId = await resolvePinnedWebhookChannelId(admin, {
			workspaceId: input.workspaceId,
			wabaId: input.wabaId,
			phoneNumberId: input.phoneNumberId,
		});
		resolvedChannelId = input.channelId ?? pinnedChannelId;
	}
	if (!resolvedWorkspaceId && input.wabaId) {
		wabaRoutingAttempted = true;
		// Template lifecycle webhooks carry the WABA id in entry.id, not metadata.phone_number_id.
		// Multiple active phone numbers can share one WABA; route only when they all belong
		// to one workspace, then pick a deterministic channel for the event row.
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const channels = await (admin as any)
			.from("channels")
			.select("workspace_id, id")
			.eq("waba_id", input.wabaId)
			.eq("provider", "meta_whatsapp_cloud")
			.eq("is_active", true)
			.order("created_at", { ascending: false });
		const rows = (channels.data ?? []) as Array<{
			readonly workspace_id?: string;
			readonly id?: string;
		}>;
		const workspaceIds: string[] = [
			...new Set<string>(
				rows
					.map((row) => row.workspace_id)
					.filter((id: string | undefined): id is string => Boolean(id)),
			),
		];
		if (workspaceIds.length === 1) {
			resolvedWorkspaceId = workspaceIds[0];
			resolvedChannelId = rows.find(
				(row) => row.workspace_id === resolvedWorkspaceId,
			)?.id;
		}
	}
	if (wabaRoutingAttempted && !resolvedWorkspaceId) {
		throw new Error(
			"recordWebhookEventRow: workspaceId could not be resolved for WABA webhook routing",
		);
	}
	if (!resolvedWorkspaceId && input.phoneNumberId) {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const routing = await (admin as any)
			.from("phone_number_routing")
			.select("workspace_id, channel_id")
			.eq("phone_number_id", input.phoneNumberId)
			.eq("is_active", true)
			.single();
		if (routing.data) {
			resolvedWorkspaceId = routing.data.workspace_id;
			resolvedChannelId = routing.data.channel_id;
		}
	}

	// Fallback: if still no workspaceId, try to match by phone_number_id in channels table
	// (phone_number_routing may not be populated for single-workspace setups)
	// If we have a workspaceId hint (from ?w= param), filter by it to avoid cross-tenant collision
	// when multiple workspaces share the same phone_number_id.
	if (!resolvedWorkspaceId && input.phoneNumberId) {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		let channelQuery = (admin as any)
			.from("channels")
			.select("workspace_id, id")
			.eq("phone_number_id", input.phoneNumberId)
			.eq("provider", "meta_whatsapp_cloud")
			.eq("is_active", true);
		// Prefer the workspace that matches the hint if provided
		if (input.workspaceId) {
			channelQuery = channelQuery.eq("workspace_id", input.workspaceId);
		}
		// Order by most recently created to prefer newly configured channels over legacy ones
		channelQuery = channelQuery.order("created_at", { ascending: false });
		const channelMatch = await channelQuery.maybeSingle();
		if (channelMatch.data) {
			resolvedWorkspaceId = channelMatch.data.workspace_id;
			resolvedChannelId = channelMatch.data.id;
		}
	}

	// Last resort is allowed only for explicit single-tenant self-hosted installs.
	// Hosted/SaaS must fail closed instead of storing an unrouteable webhook on
	// whichever workspace happens to be first.
	if (!resolvedWorkspaceId && keys().SELF_HOSTED === "true") {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const singleWorkspace = await (admin as any)
			.from("workspaces")
			.select("id")
			.order("created_at", { ascending: true })
			.limit(1)
			.maybeSingle();
		if (singleWorkspace.data) {
			resolvedWorkspaceId = singleWorkspace.data.id;
		}
	}

	if (!resolvedWorkspaceId) {
		throw new Error(
			"recordWebhookEventRow: workspaceId could not be resolved (no workspaceId or phoneNumberId routing found)",
		);
	}

	const context = await resolveWorkspaceContext(admin, {
		workspaceId: resolvedWorkspaceId,
		channelId: resolvedChannelId,
	});
	const insertPayload = {
		workspace_id: context.workspaceId,
		channel_id: context.channelId ?? null,
		direction: input.direction ?? "inbound",
		source: input.source,
		topic: input.topic ?? null,
		delivery_id: input.deliveryId ?? null,
		dedupe_key: input.dedupeKey ?? null,
		signature_header: input.signatureHeader ?? null,
		signature_valid: input.signatureValid ?? false,
		request_headers: input.requestHeaders ?? {},
		raw_body: input.rawBody ?? null,
		payload: input.payload,
		processing_status:
			input.processingStatus ?? (input.signatureValid ? "processed" : "failed"),
		attempt_count: input.attemptCount ?? 1,
		last_error:
			input.lastError ??
			((input.signatureValid ?? false) ? null : "invalid_signature"),
		processed_at:
			input.processingStatus === "processed" ||
			(!input.processingStatus && input.signatureValid)
				? nowIso()
				: null,
		trace_id: input.traceId ?? null, // BORD-207: correlation ID
	};

	// When we have a dedupe_key, use upsert(ignoreDuplicates) so two concurrent
	// Meta retries for the same payload don't race past findExistingWebhookEvent
	// and crash the second INSERT on the unique constraint. The race window is
	// small but real under burst load — Meta will retry within seconds when we
	// return >2xx. On duplicate hit, .select() returns an empty array; we then
	// re-load the winning row by dedupe_key. delivery_id-only paths keep the
	// plain insert because there is no unique index on delivery_id.
	if (input.dedupeKey) {
		const upsertResult = await admin
			.from("webhook_events")
			.upsert(insertPayload, {
				onConflict: "dedupe_key",
				ignoreDuplicates: true,
			})
			.select(WEBHOOK_EVENT_RETURN_COLUMNS);

		if (upsertResult.error) {
			throw new Error(`insert webhook event: ${upsertResult.error.message}`);
		}

		const inserted = (upsertResult.data ?? [])[0] ?? null;
		if (inserted) {
			return inserted;
		}

		// Duplicate — load the row that won the race.
		const racedResult = await admin
			.from("webhook_events")
			.select(WEBHOOK_EVENT_RETURN_COLUMNS)
			.eq("dedupe_key", input.dedupeKey)
			.single();
		return expectData(
			racedResult.data,
			racedResult.error,
			"load webhook event after dedupe-key race",
		);
	}

	const insertResult = await admin
		.from("webhook_events")
		.insert(insertPayload)
		.select(WEBHOOK_EVENT_RETURN_COLUMNS)
		.single();

	return expectData(
		insertResult.data,
		insertResult.error,
		"insert webhook event",
	);
};

export const recordWebhookEventInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<{
	readonly id: string;
	readonly source: string;
	readonly topic?: string;
	readonly signatureValid: boolean;
	readonly receivedAt: string;
	readonly payload: Json;
	readonly workspace_id: string;
}> => {
	const row = await recordWebhookEventRowInSupabase(admin, input);
	return {
		id: row.id,
		source: row.source,
		topic: row.topic ?? undefined,
		signatureValid: row.signature_valid,
		receivedAt: row.received_at,
		payload: row.payload,
		workspace_id: row.workspace_id ?? "",
	};
};

export const getWebhookEventByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	webhookId: string,
	workspaceId: string,
): Promise<WebhookDelivery | null> => {
	const query = admin
		.from("webhook_events")
		.select("*")
		.eq("id", webhookId)
		.eq("workspace_id", workspaceId);
	const result = await query.maybeSingle();

	if (result.error) {
		throw new Error(`get webhook event by id: ${result.error.message}`);
	}

	return result.data ? mapWebhookRow(result.data) : null;
};

interface WebhookProcessingRun {
	readonly timer: StageTimer;
	workspaceId: string | null;
	messageCount: number;
	statusCount: number;
	/** Effect gates whose completed groups are not yet persisted. */
	readonly unflushedGates: Set<InboundEffectGate>;
}

const logWebhookProcessingTiming = (
	webhookEventId: string,
	run: WebhookProcessingRun,
	outcome: "ok" | "error",
	error?: unknown,
) => {
	const mode = resolveWebhookStageTimingLogMode();
	if (mode === "off") return;
	const { totalMs, stages } = run.timer.snapshot();
	if (
		mode === "default" &&
		outcome === "ok" &&
		run.messageCount === 0 &&
		totalMs < 1_000
	) {
		return;
	}
	// Ids, counts and durations only — never payload contents.
	console.log(
		JSON.stringify({
			level: outcome === "ok" ? "info" : "warn",
			event: "webhook.process.timing",
			webhook_event_id: webhookEventId,
			workspace_id: run.workspaceId,
			outcome,
			total_ms: totalMs,
			stages,
			message_count: run.messageCount,
			status_count: run.statusCount,
			last_completed_stage: run.timer.lastStage,
			...(outcome === "error"
				? { error_name: error instanceof Error ? error.name : "UnknownError" }
				: {}),
		}),
	);
};

/**
 * Process one stored Meta webhook envelope (job `process_webhook_event`).
 *
 * BORD-1093 wraps the handler with per-stage timing (MSG-24) and, when the
 * effect ledger is on, persists the side effects that did complete before a
 * failure so the retry re-runs only the rest (MSG-06).
 */
export const processStoredWebhookEventInSupabase = async (
	admin: SupabaseClient<Database>,
	webhookEventId: string,
) => {
	const run: WebhookProcessingRun = {
		timer: createStageTimer(),
		workspaceId: null,
		messageCount: 0,
		statusCount: 0,
		unflushedGates: new Set(),
	};
	try {
		const result = await processStoredWebhookEventInner(
			admin,
			webhookEventId,
			run,
		);
		logWebhookProcessingTiming(webhookEventId, run, "ok");
		return result;
	} catch (error) {
		for (const gate of run.unflushedGates) {
			try {
				await gate.flush(admin);
			} catch (flushError) {
				console.warn(
					`[processStoredWebhookEvent] effect ledger flush failed for webhook ${webhookEventId}: ${flushError instanceof Error ? flushError.message : String(flushError)}`,
				);
			}
		}
		logWebhookProcessingTiming(webhookEventId, run, "error", error);
		throw error;
	}
};

const processStoredWebhookEventInner = async (
	admin: SupabaseClient<Database>,
	webhookEventId: string,
	run: WebhookProcessingRun,
) => {
	const { timer } = run;
	const effectLedgerEnabled = isWebhookEffectLedgerEnabled();
	const earlyBroadcastEnabled = isWebhookEarlyBroadcastEnabled();
	const eventResult = await admin
		.from("webhook_events")
		.select("*")
		.eq("id", webhookEventId)
		.maybeSingle();

	if (eventResult.error) {
		throw new Error(
			`load webhook event ${webhookEventId}: ${eventResult.error.message}`,
		);
	}

	const event = eventResult.data;
	if (!event) {
		throw new Error(`webhook event ${webhookEventId} not found`);
	}
	run.workspaceId = event.workspace_id ?? null;
	timer.lap("load_event");

	const payloadRecord = extractPayloadRecord(event.payload);
	const parsedPayload = webhookEnvelopeSchema.safeParse(payloadRecord);

	if (!parsedPayload.success) {
		await markWebhookEventProcessing(admin, webhookEventId, {
			status: "failed",
			lastError: "invalid_payload",
		});
		throw new Error(`webhook event ${webhookEventId} has invalid payload`);
	}
	timer.lap("parse");

	const context = await resolveWorkspaceContext(admin, {
		workspaceId: event.workspace_id as string,
		channelId: event.channel_id ?? undefined,
	});
	timer.lap("resolve_context");
	const normalized = extractMetaWebhookSignals(parsedPayload.data);
	run.messageCount = normalized.messages.length;
	run.statusCount = normalized.statuses.length;
	timer.lap("normalize");
	let processedMessages = 0;
	let duplicateMessages = 0;
	let processedStatuses = 0;
	let unmatchedStatuses = 0;
	let processedAccountAlerts = 0;
	const scopedInboundMessages: ScopedInboundMessageBroadcastPayload[] = [];
	const scopedStatusUpdates: ScopedStatusBroadcastPayload[] = [];
	/** WEBHOOK_EARLY_BROADCAST: conversations already announced after insert. */
	const earlyBroadcastConversationIds = new Set<string>();

	for (const message of normalized.messages) {
		const channelId = await ensureChannelForSignal(admin, context.workspaceId, {
			phoneNumberId: message.phoneNumberId,
			displayPhoneNumber: message.displayPhoneNumber,
			wabaId: message.wabaId,
			existingChannelId: event.channel_id,
		});
		timer.lap("msg.channel");
		const { contact, isNew } = await upsertInboundContact(
			admin,
			context.workspaceId,
			{
				waId: message.from,
				profileName: message.profileName,
				timestamp: message.timestamp,
			},
		);
		timer.lap("msg.contact");
		const conversation = await findOrCreateConversation(admin, {
			workspaceId: context.workspaceId,
			channelId,
			contactId: contact.id,
			timestamp: message.timestamp,
		});
		timer.lap("msg.conversation");
		const existingMessage = await admin
			.from("messages")
			.select("id")
			.eq("workspace_id", context.workspaceId)
			.eq("provider_message_id", message.providerMessageId)
			.maybeSingle();

		if (existingMessage.error) {
			throw new Error(
				`load inbound message ${message.providerMessageId}: ${existingMessage.error.message}`,
			);
		}
		timer.lap("msg.existing_check");

		// BORD-342: download Meta-hosted media and re-host in our bucket.
		// Best-effort — `resolveInboundMedia` returns null for non-media
		// types and never throws. Extracted to a variable so the audio
		// transcription job can reference mediaS3Key below.
		const resolvedMedia =
			(await resolveInboundMedia(
				context.workspaceId,
				message.providerMessageId,
				message.type,
				message.raw,
				message.media,
			)) ?? undefined;
		timer.lap("msg.media");

		const flowResponseRedacted =
			message.replyKind === "interactive_flow"
				? message.flowResponseParseError !== undefined
					? { parseError: message.flowResponseParseError }
					: redactFlowResponseForStorage(message.flowResponse)
				: undefined;
		const persistedMessage = await upsertInboundMessage(admin, {
			workspaceId: context.workspaceId,
			conversationId: conversation.id,
			channelId,
			contactId: contact.id,
			providerMessageId: message.providerMessageId,
			body: message.body,
			profileName: message.profileName,
			timestamp: message.timestamp,
			raw: message.raw,
			type: message.type,
			buttonId: message.buttonId,
			buttonTitle: message.buttonTitle,
			replyDescription: message.replyDescription,
			reaction: message.reaction,
			replyKind: message.replyKind,
			quotedProviderMessageId: message.quotedProviderMessageId,
			...(message.replyKind === "interactive_flow"
				? {
						flowResponseRedacted,
						...(message.flowResponseParseError
							? { flowResponseParseError: message.flowResponseParseError }
							: {}),
					}
				: {}),
			media: resolvedMedia,
			referral: message.referral,
			// BORD-414: persist unsupported-message error info (code 131051
			// details) so the inbox can render a descriptive placeholder.
			unsupported: extractUnsupportedMessageInfo(message.type, message.raw),
			// BORD-1093 (MSG-06): stamp effect ownership in the same INSERT.
			...(effectLedgerEnabled
				? {
						inboundEffectsMarker: buildInboundEffectsMarker({
							webhookEventId,
							newContact: isNew,
						}),
					}
				: {}),
		});
		timer.lap("msg.insert");
		await insertMessageEvent(admin, {
			workspaceId: context.workspaceId,
			messageId: persistedMessage.id,
			eventType: "webhook.message.received",
			providerEventId: `${webhookEventId}:message:${message.providerMessageId}`,
			payload: message.raw as Json,
		});
		timer.lap("msg.received_event");

		// BORD-1093 (MSG-06): which post-insert effects this attempt still owes.
		const effects = await resolveInboundEffectGate(admin, {
			ledgerEnabled: effectLedgerEnabled,
			workspaceId: context.workspaceId,
			webhookEventId,
			message: persistedMessage,
			existedBefore: Boolean(existingMessage.data),
			isNewContact: isNew,
		});
		run.unflushedGates.add(effects);
		timer.lap("msg.effect_gate");

		// BORD-1093 (MSG-08 / FE-18): publish as soon as the message row is
		// committed instead of after every side effect of the envelope. The
		// broadcast is idempotent for clients (keyed by message id), so a retry
		// of the owning event may publish it again.
		let broadcastedEarly = false;
		if (earlyBroadcastEnabled && effects.owned) {
			void broadcastEvent(
				context.workspaceId,
				MESSAGE_RECEIVED,
				buildScopedInboundMessagePayload(webhookEventId, persistedMessage),
			);
			// Conversation-scoped (review B2): an unscoped CONVERSATION_UPDATED
			// makes every open inbox tab run a full 250-row list refresh.
			void broadcastEvent(context.workspaceId, CONVERSATION_UPDATED, {
				webhookEventId,
				conversationId: persistedMessage.conversation_id,
			});
			earlyBroadcastConversationIds.add(persistedMessage.conversation_id);
			broadcastedEarly = true;
		}
		timer.lap("msg.early_broadcast");

		if (message.reaction?.targetProviderMessageId) {
			try {
				await recordInboundReactionInSupabase(admin, {
					workspaceId: context.workspaceId,
					reactionProviderMessageId: message.providerMessageId,
					targetProviderMessageId: message.reaction.targetProviderMessageId,
					emoji: message.reaction.emoji,
					timestamp: message.timestamp,
					raw: message.raw,
				});
			} catch (reactionError) {
				console.warn(
					`[processStoredWebhookEvent] reaction linkage failed for message ${persistedMessage.id}: ${reactionError instanceof Error ? reactionError.message : String(reactionError)}`,
				);
			}
		}

		timer.lap("msg.reaction");

		if (hasMetaReferralSignal(message.referral)) {
			let attributionId: string | null = null;
			// Attribution rows are only created for attributable Meta sources
			// (ad/post). URL-only / non-attributable referrals skip the row but
			// still get the "meta" conversation label below for operator
			// visibility that the thread originated from a Meta link.
			if (
				message.referral &&
				isMetaReferralAttributionSource(message.referral.sourceType)
			) {
				try {
					attributionId = await recordCtwaAttributionInSupabase(admin, {
						workspaceId: context.workspaceId,
						conversationId: conversation.id,
						contactId: contact.id,
						messageId: persistedMessage.id,
						channelId,
						waId: message.from,
						firstSeenAt: message.timestamp,
						referral: message.referral,
					});
					if (message.referral.sourceType !== "ad" && attributionId) {
						// Meta post referrals are first-touch attribution for the same
						// operator UI, but their source_id is not a Marketing API ad id.
						// Mark them terminal so the inbox card does not show a stuck
						// enrichment queue and the worker never calls Graph for a post id.
						// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
						await (admin as any)
							.from("conversation_attributions")
							.update({
								enrichment_status: "unavailable",
								enrichment_attempted_at: new Date().toISOString(),
								enrichment_error: "source_type_not_ad",
								updated_at: new Date().toISOString(),
							})
							.eq("workspace_id", context.workspaceId)
							.eq("id", attributionId);
					}
				} catch (attributionError) {
					console.warn(
						`[processStoredWebhookEvent] CTWA attribution failed for message ${persistedMessage.id}: ${attributionError instanceof Error ? attributionError.message : String(attributionError)}`,
					);
				}
			}
			try {
				await ensureMetaConversationLabel(admin, {
					workspaceId: context.workspaceId,
					conversationId: conversation.id,
				});
			} catch (labelError) {
				console.warn(
					`[processStoredWebhookEvent] CTWA meta label failed for conversation ${conversation.id}: ${labelError instanceof Error ? labelError.message : String(labelError)}`,
				);
			}
			if (attributionId && message.referral?.sourceType === "ad") {
				try {
					const { queueLeadCapiEventForAttribution } = await import(
						"./meta-capi-lead-events"
					);
					await queueLeadCapiEventForAttribution(admin, {
						workspaceId: context.workspaceId,
						channelId,
						contactId: contact.id,
						conversationId: conversation.id,
						attributionId,
						ctwaClid: message.referral.ctwaClid ?? null,
						waId: message.from,
						eventTime: message.timestamp,
					});
				} catch (queueError) {
					console.warn(
						`[processStoredWebhookEvent] CTWA CAPI Lead queue failed for attribution ${attributionId}: ${queueError instanceof Error ? queueError.message : String(queueError)}`,
					);
				}
				try {
					const { queueCtwaAttributionEnrichmentJob } = await import(
						"./ctwa-attribution-enrichment"
					);
					await queueCtwaAttributionEnrichmentJob(admin, {
						workspaceId: context.workspaceId,
						attributionId,
						conversationId: conversation.id,
						sourceId: message.referral.sourceId ?? null,
						reason: "ctwa-inbound",
					});
				} catch (queueError) {
					console.warn(
						`[processStoredWebhookEvent] CTWA enrichment queue failed for attribution ${attributionId}: ${queueError instanceof Error ? queueError.message : String(queueError)}`,
					);
				}
			}
		}

		timer.lap("msg.ctwa");

		if (message.replyKind === "interactive_flow") {
			try {
				const metaFlowId = extractMetaFlowIdFromFlowReply(message.raw);
				await recordWhatsappFlowEventInSupabase(admin, {
					workspaceId: context.workspaceId,
					metaFlowId,
					contactId: contact.id,
					conversationId: conversation.id,
					messageId: persistedMessage.id,
					eventType: "flow.completed",
					eventKey: `flow.completed:${message.providerMessageId}`,
					flowToken: message.flowToken ?? null,
					responseRedacted: flowResponseRedacted,
					...(message.flowResponse !== undefined
						? { responseJson: message.flowResponse }
						: {}),
					providerEventId: message.providerMessageId,
					rawPayload: message.raw,
				});
			} catch (flowEventError) {
				console.warn(
					`[processStoredWebhookEvent] flow event record failed for message ${persistedMessage.id}: ${flowEventError instanceof Error ? flowEventError.message : String(flowEventError)}`,
				);
			}
		}

		timer.lap("msg.flow_event");

		// BORD-227: Classify inbound message (fire-and-forget)
		void classifyAndTagMessage(
			persistedMessage.id,
			message.body ?? "",
			context.workspaceId,
		);

		// BORD-XXX: Queue audio transcription job (best-effort, idempotent)
		if (message.type === "audio" && resolvedMedia?.mediaS3Key) {
			try {
				await queueOutboxJobInSupabase(
					admin,
					{
						jobType: "audio.transcribe",
						priority: 15, // best-effort enrichment — runs after real-time webhook/operator traffic (priority 10) but before template batches (40)
						dedupeKey: `audio.transcribe:${persistedMessage.id}`,
						payload: {
							messageId: persistedMessage.id,
							conversationId: conversation.id,
							mediaS3Key: resolvedMedia.mediaS3Key,
							mediaMimeType: resolvedMedia.mediaMimeType ?? null,
						} as Json,
					},
					context.workspaceId,
				);
			} catch (transcribeQueueErr) {
				console.warn(
					`[processStoredWebhookEvent] audio transcription queue failed for message ${persistedMessage.id}: ${String(transcribeQueueErr)}`,
				);
			}
		}

		timer.lap("msg.audio_queue");

		const inboundButtonId =
			message.buttonId ?? extractInboundButtonId(message.type, message.raw);
		if (inboundButtonId) {
			try {
				await executeCampaignResponseRouteInSupabase(
					admin,
					context.workspaceId,
					{
						contactId: contact.id,
						channelId,
						conversationId: conversation.id,
						buttonId: inboundButtonId,
						buttonTitle: message.buttonTitle ?? message.body,
						inboundMessageId: persistedMessage.id,
						providerMessageId: message.providerMessageId,
						originProviderMessageId: extractInboundReplyContextMessageId(
							message.raw,
						),
					},
				);
			} catch (campaignRouteError) {
				// Non-critical — never lose inbound persistence because a campaign
				// side-effect failed. The executor logs safe no-ops for unknown
				// sources/buttons and throws only for actual storage failures.
				console.warn(
					`[processStoredWebhookEvent] campaign response routing failed for contact ${contact.id}: ${campaignRouteError instanceof Error ? campaignRouteError.message : String(campaignRouteError)}`,
				);
			}
		}

		timer.lap("msg.campaign_route");

		// BORD-193: Consent keyword detection (supersedes H-06 opt-out-only logic)
		if (effects.owned) {
			// Phase 5: Auto-unarchive: if this conversation was archived and a new inbound message
			// arrives, bring it back into the normal inbox immediately. The realtime broadcast
			// fires AFTER this update so clients receive archived_at=null in the update payload.
			// Note: findOrCreateConversation also clears archived_at in its update path; this
			// explicit block adds observability logging and acts as a belt-and-suspenders guard.
			const archivedAt = readConversationActionColumns(conversation).archivedAt;
			if (archivedAt != null && effects.shouldRun("auto_unarchive")) {
				const unarchiveResult = await asConversationArchiveMutationClient(admin)
					.from("conversations")
					.update({ archived_at: null, closed_at: null })
					.eq("id", conversation.id)
					.eq("workspace_id", context.workspaceId)
					.not("archived_at", "is", null); // idempotent guard
				if (unarchiveResult.error) {
					console.error(
						`[webhook] failed to auto-unarchive conversation ${conversation.id}:`,
						unarchiveResult.error.message,
					);
					// Non-fatal: continue processing
				} else {
					console.log(
						`[webhook] auto-unarchived conversation ${conversation.id} on new inbound from contact`,
					);
					effects.markDone("auto_unarchive");
				}
			}

			// BORD-61: Auto-consent for new contacts — inbound message = implicit opt-in
			// (they initiated contact). Do not re-subscribe previously unsubscribed contacts.
			if (
				effects.newContact &&
				contact.subscriber_status !== "unsubscribed" &&
				effects.shouldRun("consent_opt_in")
			) {
				await recordInboundConsentEventOnce(admin, {
					workspaceId: context.workspaceId,
					contactId: contact.id,
					channelId,
					eventType: "opted_in",
					source: "inbound_message",
					actor: "system",
					metadata: {
						reason: "contact_initiated_conversation",
						providerMessageId: message.providerMessageId,
					},
				});
				effects.markDone("consent_opt_in");
			}

			const consentKeyword = message.replyKind
				? null
				: detectConsentKeyword(message.body);
			if (consentKeyword !== null && effects.shouldRun("consent_keyword")) {
				const eventType = consentKeyword === "stop" ? "opted_out" : "opted_in";
				// Record consent event (trigger updates contacts.consent_state).
				await recordInboundConsentEventOnce(admin, {
					workspaceId: context.workspaceId,
					contactId: contact.id,
					channelId,
					eventType,
					source: "keyword",
					actor: "system",
					metadata: {
						keyword: message.body.trim().toUpperCase(),
						providerMessageId: message.providerMessageId,
					},
				});

				// Keep legacy subscriber_status in sync for existing callers that
				// still read the old field.
				const legacyStatus =
					consentKeyword === "stop" ? "unsubscribed" : "subscribed";
				const statusUpdate = await admin
					.from("contacts")
					.update({ subscriber_status: legacyStatus })
					.eq("id", contact.id);
				if (statusUpdate.error) {
					throw new Error(
						`update subscriber_status for consent-keyword contact ${contact.id}: ${statusUpdate.error.message}`,
					);
				}

				await insertAuditLog(admin, {
					workspaceId: context.workspaceId,
					actorType: "system",
					action:
						consentKeyword === "stop"
							? "contact.unsubscribed"
							: "contact.resubscribed",
					entityType: "contact",
					entityId: contact.id,
					summary: `Contact ${contact.id} sent consent keyword "${message.body.trim()}" (${consentKeyword}).`,
				});

				// Auto-archive on STOP only if an acknowledgement path exists.
				// Campaign-originated STOP replies may need to queue the friendly
				// acknowledgement journey first; archiving immediately can hide a warm
				// customer before the promised "Nessun problema..." message is sent.
				if (consentKeyword === "stop") {
					const recentAck = await admin
						.from("messages")
						.select("id")
						.eq("workspace_id", context.workspaceId)
						.eq("conversation_id", conversation.id)
						.eq("direction", "outbound")
						.ilike("body", "Nessun problema,%")
						.gte(
							"created_at",
							new Date(Date.now() - 5 * 60 * 1000).toISOString(),
						)
						.order("created_at", { ascending: false })
						.limit(1)
						.maybeSingle();
					const recentAckQueued = Boolean(recentAck.data?.id);
					if (!recentAckQueued) {
						console.warn(
							`[webhook] delaying STOP auto-archive for conversation ${conversation.id}: no recent acknowledgement message found`,
						);
					} else {
						const archiveUpdate = await asConversationArchiveMutationClient(
							admin,
						)
							.from("conversations")
							.update({ archived_at: new Date().toISOString() })
							.eq("id", conversation.id)
							.eq("workspace_id", context.workspaceId)
							.is("archived_at", null);
						if (archiveUpdate.error) {
							console.error(
								`[webhook] failed to auto-archive on opt-out for conversation ${conversation.id}:`,
								archiveUpdate.error.message,
							);
						}
					}
				}
				effects.markDone("consent_keyword");
			}
		}
		timer.lap("msg.consent");

		if (!effects.owned) {
			duplicateMessages += 1;
		} else {
			processedMessages += 1;
			if (!broadcastedEarly) {
				scopedInboundMessages.push(
					buildScopedInboundMessagePayload(webhookEventId, persistedMessage),
				);
			}

			// BORD-311: Auto-trigger contact.created journeys for new contacts
			if (effects.newContact && effects.shouldRun("contact_created_journeys")) {
				try {
					// biome-ignore lint/suspicious/noExplicitAny: journeys table trigger column
					const { data: journeysToTrigger } = await (admin as any)
						.from("journeys")
						.select("id")
						.eq("workspace_id", context.workspaceId)
						.eq("status", "active")
						.eq("trigger", "contact.created");

					for (const journey of journeysToTrigger ?? []) {
						try {
							await queueOutboxJobInSupabase(
								admin,
								{
									jobType: "journey_trigger",
									// BORD-1093 review B3: one contact.created run per journey
									// and contact, even if this group re-runs (crash before
									// the ledger flush, the same job running twice, replay).
									dedupeKey: `journey:contact.created:${journey.id}:${contact.id}`,
									payload: {
										journeyId: journey.id,
										contactId: contact.id,
										channelId,
										triggerContext: {
											source: "contact.created",
											inboundMessageId: persistedMessage.id,
										},
									} as Json,
								},
								context.workspaceId,
							);
						} catch (enqueueError) {
							// Already queued by an earlier run of this group: done.
							if (!isDuplicateOutboxJobError(enqueueError)) {
								throw enqueueError;
							}
						}
					}
					effects.markDone("contact_created_journeys");
				} catch (journeyTriggerError) {
					// Non-critical — don't break inbound processing
					console.warn(
						`[processStoredWebhookEvent] journey trigger enqueue failed for contact ${contact.id}: ${journeyTriggerError instanceof Error ? journeyTriggerError.message : String(journeyTriggerError)}`,
					);
				}
			}

			// BORD-313/BORD-430: Check if there's a journey wait for this contact
			// and queue resume with a complete snapshot. The wait is deleted only by
			// resumeJourneyRun after successful resume so the outbox job never loses
			// the data it needs.
			if (effects.shouldRun("journey_resume")) {
				try {
					await queueJourneyResumeForInboundReply(admin, {
						workspaceId: context.workspaceId,
						contactId: contact.id,
						channelId,
						buttonId:
							message.buttonId ??
							extractInboundButtonId(message.type, message.raw),
						replyText: message.body ?? null,
						replyType:
							message.replyKind === "interactive_flow"
								? "flow"
								: MEDIA_TYPES.has(message.type)
									? "any"
									: undefined,
						flowToken: message.flowToken ?? null,
						flowResponse: message.flowResponse ?? null,
						inboundMessageId: persistedMessage.id,
					});
					effects.markDone("journey_resume");
				} catch (journeyResumeError) {
					if (isDuplicateOutboxJobError(journeyResumeError)) {
						// `journey.resume:<wait>` already queued by an earlier run.
						effects.markDone("journey_resume");
					} else {
						// Non-critical — don't break inbound processing
						console.warn(
							`[processStoredWebhookEvent] journey resume check failed for contact ${contact.id}: ${journeyResumeError instanceof Error ? journeyResumeError.message : String(journeyResumeError)}`,
						);
					}
				}
			}
			timer.lap("msg.journeys");

			// BORD-192: Auto-trigger agent.run when channel has auto-reply enabled.
			// New inbound messages only — skip duplicates to avoid repeated agent runs.
			if (effects.shouldRun("auto_reply")) {
				try {
					// biome-ignore lint/suspicious/noExplicitAny: auto_reply_* columns not yet in generated types
					const channelRow = await (admin as any)
						.from("channels")
						.select("auto_reply_mode, auto_reply_agent_id")
						.eq("id", channelId)
						.maybeSingle();

					const autoReplyMode =
						typeof channelRow?.data?.auto_reply_mode === "string"
							? (channelRow.data.auto_reply_mode as string)
							: "off";
					const autoReplyAgentId =
						typeof channelRow?.data?.auto_reply_agent_id === "string"
							? (channelRow.data.auto_reply_agent_id as string)
							: null;

					// BORD-467: Skip auto-reply if conversation already needs a human agent.
					// A journey handoff (or any other needs_human=true path) means a real
					// person should take over — the generic AI agent must not interrupt.
					const conversationNeedsHuman =
						(conversation as unknown as Record<string, unknown>).needs_human ===
						true;
					// Pause Robot: independent of needs_human — operator silence for robot.
					const conversationRobotPaused = isRobotPausedAt(
						(conversation as unknown as { robot_paused_until?: string | null })
							.robot_paused_until ?? null,
					);

					if (
						autoReplyMode !== "off" &&
						autoReplyAgentId &&
						!conversationNeedsHuman &&
						!conversationRobotPaused
					) {
						const doorbell = isOutboxDoorbellEnabled();
						const agentRunWrite = admin.from("outbox_jobs").insert({
							workspace_id: context.workspaceId,
							job_type: "agent.run",
							status: "pending",
							priority: 60,
							scheduled_at: nowIso(),
							attempt_count: 0,
							max_attempts: 5,
							dedupe_key: `agent.run:${conversation.id}:${persistedMessage.id}`,
							payload: {
								agentId: autoReplyAgentId,
								conversationId: conversation.id,
								messageId: persistedMessage.id,
								workspaceId: context.workspaceId,
								mode: autoReplyMode,
								triggerSource: "webhook.inbound",
							} as Json,
						});
						// BORD-1091: return the row only while the doorbell is on.
						const agentRunInsert = doorbell
							? await agentRunWrite.select(OUTBOX_DOORBELL_JOB_COLUMNS)
							: await agentRunWrite;
						// A duplicate means an earlier run already queued it; any other
						// error must not be recorded as done (review N5).
						if (
							agentRunInsert.error &&
							!isDuplicateOutboxJobError(agentRunInsert.error)
						) {
							throw new Error(
								`queue agent.run: ${agentRunInsert.error.message}`,
							);
						}
						if (doorbell && !agentRunInsert.error) {
							await ringOutboxDoorbellsForRows(agentRunInsert.data);
						}
					}
					effects.markDone("auto_reply");
				} catch (error) {
					// Non-critical — a missed auto-trigger must not break inbound processing.
					console.warn(
						`[processStoredWebhookEvent] auto-reply enqueue failed for conversation ${conversation.id}: ${
							error instanceof Error ? error.message : String(error)
						}`,
					);
				}
			}
		}
		timer.lap("msg.auto_reply");

		// BORD-818: Proactive GB-Agent draft — auto-generate a GBCA draft on
		// arrival of every new inbound message (subject to workspace settings and
		// label filters).  Non-critical — must not break inbound processing.
		// Flow-completion trigger + auto-send-first (BORD-818 follow-up): when
		// proactiveDraftTriggerMode === 'flow_completion' the draft only fires
		// for WhatsApp Flow completions (message.replyKind === 'interactive_flow',
		// the same normalized signal used above to persist flowResponseRedacted)
		// or for bodies exactly matching proactiveDraftTriggerKeywords.
		//
		// BUGFIX (2026-07-02): this previously gated on `isNew`, which is the
		// *contact*-level novelty flag from upsertInboundContact (true only for
		// a brand-new WhatsApp contact's very first-ever message). A Flow
		// completion is by definition a mid-conversation event from an existing
		// contact, so the proactive draft (and therefore auto-send-first) could
		// never fire for the flow_completion trigger mode this feature exists
		// for. The correct "new inbound message" signal is the same
		// !existingMessage.data check used just above to route processedMessages
		// vs duplicateMessages — use that instead so every new (non-duplicate)
		// inbound message is eligible, matching the doc comment's stated intent.
		// BORD-1093 (MSG-06): gated on effect ownership, so a retry of the owning
		// webhook event still drafts when the first attempt failed before here.
		if (effects.shouldRun("gb_draft")) {
			try {
				const gbAgentSettings = await getGbAgentWorkspaceSettingsFromSupabase(
					admin,
					context.workspaceId,
				);

				if (gbAgentSettings.enabled && gbAgentSettings.proactiveDraftEnabled) {
					// Pause Robot: fail-closed — do not enqueue connector.proactive_draft.
					const robotPaused = isRobotPausedAt(
						(conversation as unknown as { robot_paused_until?: string | null })
							.robot_paused_until ?? null,
					);
					if (!robotPaused) {
						const initialTriggerReason = resolveProactiveTriggerReason({
							settings: gbAgentSettings,
							replyKind: message.replyKind,
							body: message.body,
						});
						// Continuation upgrade: a plain-text inbound inside an existing
						// autonomous chain classifies as "continuation" (auto-send
						// eligible) rather than the mode's default. In flow_completion
						// mode the initial reason is null for such messages (the
						// original `??` behavior); in all_inbound mode the initial
						// reason is the draft-only "all_inbound", which the
						// continuation resolver may upgrade so auto-send chains keep
						// working after the mode switch (see resolver doc comment).
						const triggerReason =
							initialTriggerReason === null ||
							initialTriggerReason === "all_inbound"
								? ((await resolveProactiveContinuationTriggerReason(admin, {
										workspaceId: context.workspaceId,
										conversationId: conversation.id,
										messageType: message.type,
										replyKind: message.replyKind,
										settings: gbAgentSettings,
									})) ?? initialTriggerReason)
								: initialTriggerReason;
						if (triggerReason !== null) {
							// (triggerReason === null means flow_completion mode and this
							// inbound is neither a Flow completion, trigger keyword, nor an
							// eligible continuation after a prior autonomous send — skip
							// silently.)
							// Check whether a pending proactive draft already exists for a
							// prior message in this conversation and replace it atomically.
							// NOTE: a parallel-webhook race (rapid double-sends) can leave more
							// than one pending proactive job for the same conversation, so we
							// must NOT assume a single row here. Take the newest pending job
							// deterministically; replaceProactiveDraftInSupabase cancels ALL
							// pending jobs for the conversation, which heals any stray rows.
							// biome-ignore lint/suspicious/noExplicitAny: outbox_jobs generated types lag migration
							const existingJob = await (admin as any)
								.from("outbox_jobs")
								.select("dedupe_key, payload")
								.eq("workspace_id", context.workspaceId)
								.eq("job_type", PROACTIVE_DRAFT_JOB_TYPE)
								.eq("status", "pending")
								.like("dedupe_key", `gb-agent-proactive:${conversation.id}:%`)
								.order("created_at", { ascending: false })
								.limit(1)
								.maybeSingle();

							const supersededMessageId =
								existingJob.data?.payload &&
								typeof existingJob.data.payload === "object" &&
								"inboundMessageId" in existingJob.data.payload &&
								typeof existingJob.data.payload.inboundMessageId === "string"
									? (existingJob.data.payload.inboundMessageId as string)
									: null;

							if (supersededMessageId) {
								// Follow-up: cancel the stale job and re-queue
								await replaceProactiveDraftInSupabase(admin, {
									workspaceId: context.workspaceId,
									conversationId: conversation.id,
									inboundMessageId: persistedMessage.id,
									supersededMessageId,
									settings: gbAgentSettings,
									triggerReason,
								});
							} else {
								// Fresh proactive draft
								await queueProactiveDraftInSupabase(admin, {
									workspaceId: context.workspaceId,
									conversationId: conversation.id,
									inboundMessageId: persistedMessage.id,
									settings: gbAgentSettings,
									triggerReason,
								});
							}
						}
					}
				}
				effects.markDone("gb_draft");
			} catch (proactiveDraftError) {
				// Non-critical — must not break inbound processing
				console.warn(
					`[processStoredWebhookEvent] proactive draft enqueue failed for conversation ${conversation.id}: ${
						proactiveDraftError instanceof Error
							? proactiveDraftError.message
							: String(proactiveDraftError)
					}`,
				);
			}
		}
		timer.lap("msg.gb_draft");

		// BORD-357: persist marketing_messages_link_click events from user_actions
		// Best-effort — must not break inbound message processing on failure.
		// BORD-1093 (MSG-07, partial): ledger-gated so a retry does not re-insert.
		if (effects.shouldRun("click_events")) {
			try {
				const rawMsg = message.raw as Record<string, unknown>;
				const userActions = Array.isArray(rawMsg.user_actions)
					? (rawMsg.user_actions as Record<string, unknown>[])
					: [];
				for (const action of userActions) {
					if (action.action_type !== "marketing_messages_link_click") {
						continue;
					}
					// Resolve the internal message UUID (best-effort — may be null if the
					// message row hasn't been committed yet in an edge case).
					// biome-ignore lint/suspicious/noExplicitAny: message_click_events not in generated types
					const msgLookup = await (admin as any)
						.from("messages")
						.select("id")
						.eq("workspace_id", context.workspaceId)
						.eq("provider_message_id", message.providerMessageId)
						.maybeSingle();
					const internalMessageId: string | null = msgLookup.data?.id ?? null;
					// Convert Unix-seconds timestamp to ISO string, fall back to now().
					const tsRaw =
						typeof rawMsg.timestamp === "string" ||
						typeof rawMsg.timestamp === "number"
							? Number(rawMsg.timestamp)
							: null;
					const occurredAt =
						tsRaw && !Number.isNaN(tsRaw)
							? new Date(tsRaw * 1000).toISOString()
							: nowIso();
					// biome-ignore lint/suspicious/noExplicitAny: message_click_events not in generated types
					const { error: clickInsertError } = await (admin as any)
						.from("message_click_events")
						.insert({
							workspace_id: context.workspaceId,
							message_id: internalMessageId,
							provider_message_id: message.providerMessageId,
							wa_id: message.from,
							click_component:
								typeof action.click_component === "string"
									? action.click_component
									: null,
							click_id:
								typeof action.click_id === "string" ? action.click_id : null,
							tracking_token:
								typeof action.tracking_token === "string"
									? action.tracking_token
									: null,
							product_id:
								typeof action.product_id === "string"
									? action.product_id
									: null,
							occurred_at: occurredAt,
						});
					if (clickInsertError) {
						console.warn(
							`[BORD-357] Failed to insert message_click_event for msg ${message.providerMessageId}: ${clickInsertError.message}`,
						);
					}
				}
				effects.markDone("click_events");
			} catch (clickErr) {
				// Non-critical — must not disrupt inbound message processing.
				console.warn(
					`[BORD-357] user_actions processing failed for msg ${message.providerMessageId}: ${clickErr instanceof Error ? clickErr.message : String(clickErr)}`,
				);
			}
		}
		timer.lap("msg.click_events");

		// BORD-1093 (MSG-06): persist the effect groups that completed, so a later
		// failure in this envelope (statuses, templates, audit) and its retry do
		// not run them again. No-op when WEBHOOK_EFFECT_LEDGER is off.
		await effects.flush(admin);
		run.unflushedGates.delete(effects);
		timer.lap("msg.effect_ledger");
	}

	for (const status of normalized.statuses) {
		const applied = await applyProviderStatusUpdate(
			admin,
			context.workspaceId,
			{
				providerMessageId: status.providerMessageId,
				status: status.status,
				timestamp: status.timestamp,
				conversationExpiration: status.conversationExpiration,
				errorCode: status.errorCode,
				raw: status.raw,
			},
		);

		if (applied) {
			processedStatuses += 1;
			scopedStatusUpdates.push(
				buildScopedStatusPayload(webhookEventId, applied),
			);
			if (
				isMetaStatusOnlyReferralConversionSource(status.conversationOriginType)
			) {
				try {
					await recordStatusOnlyReferralConversionInSupabase(admin, {
						workspaceId: context.workspaceId,
						contactId: applied.contactId,
						conversationId: applied.conversationId,
						fallbackMessageId: applied.messageId,
						status,
						occurredAt: status.timestamp ?? nowIso(),
					});
				} catch (attributionError) {
					console.warn(
						`[processStoredWebhookEvent] status-only CTWA attribution failed for message ${applied.messageId}: ${attributionError instanceof Error ? attributionError.message : String(attributionError)}`,
					);
				}
			}
		} else {
			unmatchedStatuses += 1;
		}
	}
	timer.lap("statuses");

	for (const alert of normalized.accountAlerts) {
		await upsertAccountAlertInSupabase(admin, {
			workspaceId: context.workspaceId,
			existingChannelId: event.channel_id,
			webhookEventId,
			alert,
		});
		processedAccountAlerts += 1;
	}
	timer.lap("account_alerts");

	// BORD-298 + BORD-299: Typed persistence for every other Meta webhook
	// field we subscribe to. Iterates over the raw envelope's `changes`
	// array so we can dispatch per-field without re-normalising through
	// extractMetaWebhookSignals (which only covers messages/statuses/
	// account_alerts).
	let processedDomainEvents = 0;
	let criticalDomainEvents = 0;
	for (const entry of parsedPayload.data.entry) {
		for (const change of entry.changes) {
			const field = change.field;
			if (typeof field !== "string" || !(field in DOMAIN_EVENT_FIELDS)) {
				continue;
			}
			const value =
				change.value && typeof change.value === "object"
					? (change.value as Record<string, unknown>)
					: {};
			try {
				const outcome = await handleDomainWebhookField(admin, {
					workspaceId: context.workspaceId,
					webhookEventId,
					field,
					value,
				});
				if (outcome.handled) {
					processedDomainEvents += 1;
					if (outcome.severity === "critical") {
						criticalDomainEvents += 1;
					}
					// BORD-352 / BORD-369: MM API activation. Scoped to the workspace that
					// verified (and stored) this delivery: the WABA id comes from the payload
					// and must never flip another workspace's channels.
					if (outcome.mmTermsSigned && outcome.wabaId) {
						try {
							const updated = await markWabaMmApiOnboarded(admin, {
								workspaceId: context.workspaceId,
								wabaId: outcome.wabaId,
							});
							console.log(
								JSON.stringify({
									event: "mm_api.activated",
									source: "webhook",
									workspaceId: context.workspaceId,
									wabaId: outcome.wabaId,
									channels: updated,
								}),
							);
						} catch (mmErr) {
							console.warn(
								"[mm-api] Failed to enable mm_api_enabled for waba",
								outcome.wabaId,
								(mmErr as Error).message,
							);
						}
					}
					if (
						outcome.adAccountLinked &&
						outcome.adAccountId &&
						outcome.wabaId
					) {
						try {
							await linkWabaMmAdAccount(admin, {
								workspaceId: context.workspaceId,
								wabaId: outcome.wabaId,
								adAccountId: outcome.adAccountId,
							});
						} catch (mmErr) {
							console.warn(
								"[mm-api] Failed to set mm_ad_account_id for waba",
								outcome.wabaId,
								(mmErr as Error).message,
							);
						}
					}
					// BORD-358: user_preferences webhook — update contact subscriber_status
					if (outcome.userPreferencesUpdate?.waId) {
						try {
							const { waId, status } = outcome.userPreferencesUpdate;
							await admin
								.from("contacts")
								.update({
									subscriber_status: status,
									updated_at: new Date().toISOString(),
								})
								.eq("workspace_id", context.workspaceId)
								.eq("wa_id", waId);
							console.log(
								`[user_preferences] ${waId} -> ${status} (workspace ${context.workspaceId})`,
							);
							// Auto-archive the most recent open conversation for this contact
							// when they opt out via user_preferences webhook.
							if (status === "unsubscribed") {
								const { data: contactRow } = await admin
									.from("contacts")
									.select("id")
									.eq("workspace_id", context.workspaceId)
									.eq("wa_id", waId)
									.maybeSingle();
								if (contactRow?.id) {
									const archiveUpdate =
										await asConversationArchiveMutationClient(admin)
											.from("conversations")
											.update({ archived_at: new Date().toISOString() })
											.eq("workspace_id", context.workspaceId)
											.eq("contact_id", contactRow.id)
											.is("archived_at", null);
									if (archiveUpdate.error) {
										console.error(
											`[webhook] failed to auto-archive on user_preferences opt-out for contact ${contactRow.id}:`,
											archiveUpdate.error.message,
										);
									}
								}
							}
						} catch (upErr) {
							console.warn(
								"[user_preferences] failed to update subscriber_status",
								(upErr as Error).message,
							);
						}
					}
					// BORD-354: marketing_lite webhook — update contact marketing_lite_opted_in
					if (outcome.marketingLiteUpdate?.waId) {
						try {
							const { waId, status } = outcome.marketingLiteUpdate;
							const mlOptedIn = status === "opted_in";
							// biome-ignore lint/suspicious/noExplicitAny: marketing_lite_opted_in not yet in generated types
							await (admin as any)
								.from("contacts")
								.update({
									marketing_lite_opted_in: mlOptedIn,
									updated_at: new Date().toISOString(),
								})
								.eq("workspace_id", context.workspaceId)
								.eq("wa_id", waId);
							console.log(
								`[marketing_lite] ${waId} -> ${status} (workspace ${context.workspaceId})`,
							);
						} catch (mlErr) {
							console.warn(
								"[marketing_lite] failed to update marketing_lite_opted_in",
								(mlErr as Error).message,
							);
						}
					}
					if (outcome.flowLifecycleUpdate) {
						try {
							await updateWhatsappFlowLifecycleStatusInSupabase(admin, {
								workspaceId: context.workspaceId,
								metaFlowId: outcome.flowLifecycleUpdate.metaFlowId,
								status: outcome.flowLifecycleUpdate.status,
							});
						} catch (flowLifecycleError) {
							console.warn(
								"[flows] failed to update local lifecycle status",
								(flowLifecycleError as Error).message,
							);
						}
					}
				}
			} catch (error) {
				// A single field must not blow up the whole webhook — the
				// envelope is already persisted and can be replayed.
				console.error(
					`[webhook] domain field ${field} failed:`,
					(error as Error).message,
				);
			}
		}
	}

	if (processedAccountAlerts > 0) {
		await insertAuditLog(admin, {
			workspaceId: context.workspaceId,
			actorType: "system",
			action: "account_alerts.processed",
			entityType: "account_alert",
			entityId: webhookEventId,
			summary: `Persisted ${processedAccountAlerts} account alerts from webhook ${webhookEventId}.`,
		});
	}
	timer.lap("domain_fields");

	// BORD-297: template lifecycle fields (message_template_status_update,
	// message_template_quality_update, message_template_components_update,
	// template_category_update, template_correct_category_detection).
	// Handled in a shared module so /webhooks/meta and /webhooks/whatsapp
	// produce identical DB side effects.
	const templateResult = await processTemplateFieldChangesInSupabase(admin, {
		workspaceId: context.workspaceId,
		webhookEventId,
		payload: parsedPayload.data,
	});
	timer.lap("templates");

	await markWebhookEventProcessing(admin, webhookEventId, {
		status: "processed",
		lastError: null,
	});
	await insertAuditLog(admin, {
		workspaceId: context.workspaceId,
		actorType: "system",
		action: "webhook.processed",
		entityType: "webhook_event",
		entityId: webhookEventId,
		summary: `Processed webhook ${webhookEventId}: ${processedMessages} new messages, ${duplicateMessages} duplicates, ${processedStatuses} status updates, ${unmatchedStatuses} unmatched statuses, ${processedAccountAlerts} account alerts, ${processedDomainEvents} domain events (${criticalDomainEvents} critical), ${templateResult.processed} template updates${templateResult.fields.length > 0 ? ` (${templateResult.fields.join(",")})` : ""}.`,
	});
	timer.lap("finalize");

	// BORD-203/BORD-561: Fire broadcast events so subscribed clients refresh in
	// real time. BORD-561 publishes message-scoped payloads so clients can apply
	// inbound/status updates immediately without refetching aggregate counts.
	// These are fire-and-forget — they must not block the response.
	for (const messagePayload of scopedInboundMessages) {
		void broadcastEvent(context.workspaceId, MESSAGE_RECEIVED, messagePayload);
	}
	if (earlyBroadcastEnabled) {
		// The early pair already announced each message. This final event only
		// carries post-effect state (STOP unsubscribe / auto-archive, CTWA
		// labels, campaign-route archive), so scope it to the touched
		// conversations: never an unscoped full inbox refresh (review B2).
		const touchedConversationIds = new Set([
			...earlyBroadcastConversationIds,
			...scopedInboundMessages.map((payload) => payload.conversationId),
		]);
		for (const conversationId of touchedConversationIds) {
			void broadcastEvent(context.workspaceId, CONVERSATION_UPDATED, {
				webhookEventId,
				conversationId,
			});
		}
	} else if (processedMessages > 0) {
		void broadcastEvent(context.workspaceId, CONVERSATION_UPDATED, {
			webhookEventId,
		});
	}
	for (const statusPayload of scopedStatusUpdates) {
		void broadcastEvent(
			context.workspaceId,
			MESSAGE_STATUS_UPDATED,
			statusPayload,
		);
	}
	timer.lap("broadcast");

	return {
		webhookEventId,
		processedMessages,
		duplicateMessages,
		processedStatuses,
		unmatchedStatuses,
		processedAccountAlerts,
		processedDomainEvents,
		criticalDomainEvents,
		processedTemplates: templateResult.processed,
		templateFields: templateResult.fields,
	};
};

export const ingestMetaWebhookInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<{
	readonly accepted: boolean;
	readonly mode: "supabase";
	readonly duplicate: boolean;
	readonly webhookEventId: string;
	readonly processedMessages: number;
	readonly processedStatuses: number;
	readonly processedAccountAlerts: number;
	readonly receivedAt: string;
}> => {
	const existing = await findExistingWebhookEvent(admin, input);
	const row = existing ?? (await recordWebhookEventRowInSupabase(admin, input));
	const payload = extractPayloadRecord(row.payload);
	const parsedPayload = webhookEnvelopeSchema.safeParse(payload);
	const normalized = parsedPayload.success
		? extractMetaWebhookSignals(parsedPayload.data)
		: {
				messages: [],
				statuses: [],
				accountAlerts: [],
			};

	return {
		accepted: true,
		mode: "supabase",
		duplicate: Boolean(existing),
		webhookEventId: row.id,
		processedMessages: normalized.messages.length,
		processedStatuses: normalized.statuses.length,
		processedAccountAlerts: normalized.accountAlerts.length,
		receivedAt: row.received_at,
	};
};

export const replayWebhookDeliveryInSupabase = async (
	admin: SupabaseClient<Database>,
	webhookDeliveryId: string,
	workspaceId: string,
): Promise<{
	readonly delivery: WebhookDelivery;
	readonly job: OutboxJob;
} | null> => {
	const currentResult = await admin
		.from("webhook_events")
		.select("*")
		.eq("id", webhookDeliveryId)
		.maybeSingle();

	if (currentResult.error) {
		throw new Error(`load webhook for replay: ${currentResult.error.message}`);
	}

	const current = currentResult.data;
	if (!current) {
		return null;
	}

	// Verify the webhook event belongs to the caller's workspace
	if (current.workspace_id && current.workspace_id !== workspaceId) {
		console.warn(
			`[replay] workspace scope violation: webhook ${webhookDeliveryId} belongs to workspace ${current.workspace_id}, caller workspace ${workspaceId}`,
		);
		return null;
	}

	const updateResult = await admin
		.from("webhook_events")
		.update({
			attempt_count: current.attempt_count + 1,
			processing_status: "queued",
			last_error: null,
			processed_at: null,
			dead_letter_at: null,
		})
		.eq("id", current.id)
		.select("*")
		.single();
	const row = expectData(
		updateResult.data,
		updateResult.error,
		"replay webhook",
	);
	const job = await queueOutboxJobInSupabase(
		admin,
		{
			jobType: "webhook.replay",
			dedupeKey: `replay:${webhookDeliveryId}:${row.attempt_count}`,
			priority: OUTBOX_PRIORITY.WEBHOOK_REPLAY,
			payload: {
				webhookDeliveryId,
			},
		},
		workspaceId,
	);
	await insertAuditLog(admin, {
		workspaceId: row.workspace_id as string,
		actorType: "operator",
		action: "webhook.replayed",
		entityType: "webhook_delivery",
		entityId: row.id,
		summary: `Queued replay for webhook delivery ${webhookDeliveryId}.`,
	});

	return {
		delivery: mapWebhookRow(row),
		job,
	};
};

export const replayWebhookEventInSupabase = async (
	admin: SupabaseClient<Database>,
	webhookId: string,
	workspaceId: string,
): Promise<{
	readonly replayedFromId: string;
	readonly webhookEvent: WebhookDelivery;
	readonly outboxJob: OutboxJob;
} | null> => {
	const replay = await replayWebhookDeliveryInSupabase(
		admin,
		webhookId,
		workspaceId,
	);
	if (!replay) {
		return null;
	}

	return {
		replayedFromId: webhookId,
		webhookEvent: replay.delivery,
		outboxJob: replay.job,
	};
};
