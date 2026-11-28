import { z } from "zod";

// BORD-193: consent keyword detector
export type { ConsentKeyword } from "./consent-keywords";
export {
	consentKeywordLists,
	detectConsentKeyword,
} from "./consent-keywords";
// ---------------------------------------------------------------------------
// WhatsApp Flows Management API helpers
// ---------------------------------------------------------------------------
export type {
	MetaFlowCategory,
	MetaFlowListResponse,
	MetaFlowRecord,
} from "./flows";
export {
	createMetaFlow,
	deleteMetaFlow,
	deprecateMetaFlow,
	getMetaFlow,
	getMetaFlowPreview,
	listMetaFlows,
	MetaFlowApiError,
	publishMetaFlow,
	updateMetaFlow,
	uploadMetaFlowJson,
} from "./flows";
// Marketing template routing: Cloud API vs MM API + product_policy
export type {
	MarketingProductPolicy,
	MarketingSendMode,
	MarketingSendRoute,
} from "./marketing-send-route";
export {
	isMarketingTemplateCategory,
	MARKETING_SEND_MODES,
	MM_API_STRICT_NOT_ENABLED,
	normalizeMarketingSendMode,
	resolveMarketingSendRoute,
} from "./marketing-send-route";
// Media download helper (BORD-342)
export type { DownloadedMetaMedia } from "./media";
export {
	downloadMetaMedia,
	extensionForMimeType,
	MetaMediaDownloadError,
} from "./media";
// Provider media links minted at dispatch (BORD-1109)
export type { ProviderMediaLinkResolver } from "./media-links";
export {
	MEDIA_LINK_PRESIGN_FAILED,
	MediaLinkResolutionError,
	resolveProviderMediaLinks,
} from "./media-links";
// ---------------------------------------------------------------------------
// Meta Tech Provider embedded signup onboarding helpers (Wave 1a) are NOT
// re-exported from this barrel: onboarding.ts imports `node:crypto`, and this
// barrel is reachable from the browser (Storybook) bundle. Import them from the
// dedicated server-only subpath instead: `@repo/whatsapp/onboarding`.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// WhatsApp phone number onboarding/import helpers (BORD-580)
// ---------------------------------------------------------------------------
export type {
	MetaPhoneNumberCapAwareness,
	MetaPhoneNumberCapLimits,
	MetaPhoneNumberCapSource,
	MetaPhoneNumberCodeRequestInput,
	MetaPhoneNumberCodeVerifyInput,
	MetaPhoneNumberOperationResult,
	MetaPhoneNumberRegisterInput,
	MetaPhoneNumberStatus,
	MetaPhoneNumberStatusInput,
	MetaPhoneNumberTwoStepPinInput,
	MetaWabaPhoneNumber,
	MetaWabaPhoneNumberAddInput,
	MetaWabaPhoneNumberAddResult,
	MetaWabaPhoneNumberListResponse,
	MetaWabaReviewStatus,
	MetaWabaReviewStatusInput,
} from "./phone-numbers";
export {
	addWabaPhoneNumber,
	extractPhoneNumberCapLimits,
	getPhoneNumberStatus,
	getWabaReviewStatus,
	listWabaPhoneNumbers,
	MetaPhoneNumberApiError,
	PHONE_NUMBER_STATUS_FIELDS,
	registerPhoneNumberForCloudApi,
	requestPhoneNumberVerificationCode,
	resolvePhoneNumberCapAwareness,
	setPhoneNumberTwoStepPin,
	verifyPhoneNumberCode,
} from "./phone-numbers";
// Phone-number registration error mapper (BORD-1133) — pure, browser-safe.
export type {
	MapPhoneRegistrationErrorOptions,
	PhoneRegistrationErrorCode,
	PhoneRegistrationErrorMapping,
	PhoneRegistrationErrorRule,
} from "./phone-registration-errors";
export {
	extractMetaErrorDetails,
	isMetaPhoneNumberApiErrorLike,
	mapPhoneRegistrationError,
	PHONE_REGISTRATION_ERROR_TABLE,
	resolvePhoneRegistrationErrorRule,
} from "./phone-registration-errors";
// WhatsApp text renderer — mini-markdown + variable substitution (BORD-2xx)
export type {
	OrderableButton,
	RenderOptions,
	WaButtonType,
	WaTextToken,
} from "./render";
export {
	flattenWhatsAppText,
	orderWhatsAppButtons,
	parseWhatsAppText,
} from "./render";
export type {
	ConsentState,
	EligibilityInput,
	EligibilityResult,
} from "./send-eligibility";
// Re-export send-eligibility checks (BORD-46)
export {
	checkOptOut,
	checkServiceWindow,
	isServiceWindowOpen,
	validateSendEligibility,
} from "./send-eligibility";
// Meta send-error classification + send deadline (BORD-1093)
export type {
	MetaGraphErrorDetails,
	MetaSendErrorClass,
	MetaSendErrorClassification,
} from "./send-errors";
export {
	classifyMetaSendError,
	DEFAULT_META_SEND_TIMEOUT_MS,
	extractMetaGraphError,
	isAmbiguousMetaHttpFailure,
	isPreSendNetworkError,
	META_MM_SEND_ERROR_OVERRIDES,
	META_SEND_ERROR_TABLE,
	resolveMetaSendTimeoutMs,
} from "./send-errors";
// Outbound marketing messages send — MM API (BORD-352)
export type { SendMarketingMessageInput } from "./send-marketing";
export {
	buildSendMarketingPayload,
	MetaMarketingMessageError,
	sendMarketingMessage,
} from "./send-marketing";
// Outbound media send (BORD-345)
export type {
	OutboundMediaType,
	SendMediaMessageInput,
	SendMediaMessageResult,
} from "./send-media";
export {
	buildSendMediaPayload,
	MetaMediaSendError,
	sendMediaMessage,
} from "./send-media";
// GB Viaggi starter template pack (BORD-318 UTILITY + BORD-319 MARKETING)
export type { StarterTemplate } from "./starter-templates";
export {
	STARTER_MARKETING_TEMPLATES,
	STARTER_TEMPLATES,
	STARTER_UTILITY_TEMPLATES,
} from "./starter-templates";
// ---------------------------------------------------------------------------
// Pre-submit template validator (BORD-335)
// ---------------------------------------------------------------------------
export type {
	ValidationError,
	ValidationErrorCode,
	ValidationResult,
} from "./template-validator";
export { validateTemplate } from "./template-validator";
// ---------------------------------------------------------------------------
// Template CRUD helpers (BORD-290)
// ---------------------------------------------------------------------------
export type {
	MetaTemplate,
	MetaTemplateCreateInput,
	MetaTemplateCreateResult,
	MetaTemplateDeleteResult,
	MetaTemplateError,
} from "./templates";
export {
	createMetaTemplate,
	deleteMetaTemplate,
	listMetaTemplates,
	META_API_VERSION_DEFAULT,
	MetaApiError,
} from "./templates";
// BORD-179: Meta Graph ID validators (Phone Number ID + WABA ID)
export type { ValidateMetaIdResult } from "./validate-meta-ids";
export {
	isPlaceholderMetaId,
	META_GRAPH_API_VERSION,
	validatePhoneNumberId,
	validateWabaId,
} from "./validate-meta-ids";

// ---------------------------------------------------------------------------
// Meta Template API types (Graph API v25.0)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Carousel send types (BORD-368)
// ---------------------------------------------------------------------------

export interface CarouselCardSendButton {
	readonly type: "button";
	readonly sub_type: "quick_reply" | "url";
	readonly index: string;
	readonly parameters: readonly {
		readonly type: "payload" | "text";
		readonly payload?: string;
		readonly text?: string;
	}[];
}

export interface CarouselCardSendComponent {
	readonly type: "header" | "body" | "button";
	readonly sub_type?: "quick_reply" | "url";
	readonly index?: string;
	readonly parameters?: readonly {
		readonly type: "image" | "video" | "text" | "payload";
		readonly image?: { readonly id: string };
		readonly video?: { readonly id: string };
		readonly text?: string;
		readonly payload?: string;
	}[];
}

export interface CarouselCardSend {
	readonly card_index: number;
	readonly components: readonly CarouselCardSendComponent[];
}

export interface CarouselSendComponent {
	readonly type: "carousel";
	readonly cards: readonly CarouselCardSend[];
}

/**
 * A single component definition from the Meta template response.
 * This is the _template definition_ component (different from the send-time
 * TemplateComponent which carries parameter values).
 */
export interface MetaTemplateComponent {
	readonly type: string;
	readonly format?: string;
	readonly text?: string;
	readonly buttons?: readonly Record<string, unknown>[];
	readonly example?: Record<string, unknown>;
	readonly [key: string]: unknown;
}

/** A single template record returned by the Meta Graph API. */
export interface MetaTemplateRecord {
	readonly id: string;
	readonly name: string;
	readonly status: string;
	readonly category: string;
	readonly language: string;
	readonly components: readonly MetaTemplateComponent[];
}

/** The paging cursors that Meta returns for cursor-based pagination. */
export interface MetaPagingCursors {
	readonly before?: string;
	readonly after?: string;
}

/** Full response shape from GET /{waba-id}/message_templates. */
export interface MetaTemplateListResponse {
	readonly data: readonly MetaTemplateRecord[];
	readonly paging?: {
		readonly cursors?: MetaPagingCursors;
		readonly next?: string;
	};
}

// ---------------------------------------------------------------------------
// fetchMetaTemplates – paginated fetch of all templates from Meta
// ---------------------------------------------------------------------------

export const fetchMetaTemplates = async (input: {
	readonly wabaId: string;
	readonly accessToken: string;
	readonly apiVersion?: string;
	readonly fetchFn?: typeof globalThis.fetch;
}): Promise<readonly MetaTemplateRecord[]> => {
	const version = input.apiVersion ?? "v25.0";
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	const allTemplates: MetaTemplateRecord[] = [];

	let url: string | null =
		`https://graph.facebook.com/${version}/${input.wabaId}/message_templates?fields=name,status,category,language,components&limit=100`;

	while (url) {
		const response = await fetchFn(url, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${input.accessToken}`,
				"Content-Type": "application/json",
			},
		});

		if (!response.ok) {
			const errorBody = await response.text().catch(() => "unknown error");
			throw new Error(
				`Meta template fetch failed (${response.status}): ${errorBody}`,
			);
		}

		const body = (await response.json()) as MetaTemplateListResponse;

		if (Array.isArray(body.data)) {
			for (const record of body.data) {
				allTemplates.push(record);
			}
		}

		// Follow cursor-based pagination
		const nextCursor = body.paging?.cursors?.after;
		if (nextCursor && body.paging?.next) {
			url = body.paging.next;
		} else {
			url = null;
		}
	}

	return allTemplates;
};

// ---------------------------------------------------------------------------
// validateTemplateSend – send-time template validation
// ---------------------------------------------------------------------------

export interface TemplateSendValidationInput {
	readonly templateName: string;
	readonly locale: string;
}

export interface KnownTemplate {
	readonly name: string;
	readonly locale: string;
	readonly status: string;
	readonly [key: string]: unknown;
}

export type TemplateSendValidationResult =
	| { readonly valid: true; readonly template: KnownTemplate }
	| { readonly valid: false; readonly reason: string };

/**
 * Validates that a template send is allowed based on locally-synced templates.
 * Returns the matching template on success, or a descriptive error reason.
 */
export const validateTemplateSend = (
	input: TemplateSendValidationInput,
	knownTemplates: readonly KnownTemplate[],
): TemplateSendValidationResult => {
	const normalizedLocale = input.locale.replace(/-/g, "_");
	const match = knownTemplates.find(
		(t) =>
			t.name === input.templateName &&
			t.locale.replace(/-/g, "_") === normalizedLocale,
	);

	if (!match) {
		return {
			valid: false,
			reason: `Template "${input.templateName}" with locale "${input.locale}" not found. Run a template sync or check the template name.`,
		};
	}

	if (match.status !== "approved") {
		return {
			valid: false,
			reason: `Template "${input.templateName}" (${input.locale}) has status "${match.status}" — only approved templates can be sent.`,
		};
	}

	return { valid: true, template: match };
};

export const messageStatusSchema = z.enum([
	"accepted",
	"queued",
	"sent",
	"delivered",
	"read",
	"failed",
]);

export const outboundMessageSchema = z.object({
	to: z.string().min(1),
	type: z.enum(["text", "template", "interactive", "media"]),
	body: z.string().optional(),
	templateName: z.string().optional(),
	language: z.string().optional(),
	metadata: z.record(z.string(), z.unknown()).optional(),
});

export const contactUpdateSchema = z.object({
	external_reference_id: z.string().optional(),
	phone_number: z.string().min(1),
	source_type: z.string().default("internal"),
	person_properties: z.record(z.string(), z.unknown()).default({}),
});

export const journeyTriggerSchema = z.object({
	phone_number: z.string().min(1),
	flow_id: z.string().optional(),
	trigger_id: z.string().optional(),
	payload: z.record(z.string(), z.unknown()).default({}),
});

export const webhookEnvelopeSchema = z.object({
	object: z.string(),
	entry: z.array(
		z.object({
			id: z.string(),
			changes: z.array(z.record(z.string(), z.unknown())),
		}),
	),
});

export type MessageStatus = z.infer<typeof messageStatusSchema>;
export type OutboundMessage = z.infer<typeof outboundMessageSchema>;
export type ContactUpdate = z.infer<typeof contactUpdateSchema>;
export type JourneyTrigger = z.infer<typeof journeyTriggerSchema>;
export type WebhookEnvelope = z.infer<typeof webhookEnvelopeSchema>;

export interface NormalizedWebhookMessageMedia {
	readonly id?: string;
	readonly mimeType?: string;
	readonly sha256?: string;
	readonly caption?: string;
	readonly filename?: string;
}

export interface NormalizedWebhookReferral {
	readonly sourceType?: string;
	readonly sourceId?: string;
	/** Meta Click-to-WhatsApp click id from messages[].referral.ctwa_clid. */
	readonly ctwaClid?: string;
	readonly sourceUrl?: string;
	readonly headline?: string;
	readonly body?: string;
	readonly mediaType?: string;
	readonly imageUrl?: string;
	readonly welcomeMessageText?: string;
	readonly urlParams: Record<string, string>;
	readonly utm: {
		readonly source?: string;
		readonly medium?: string;
		readonly campaign?: string;
		readonly content?: string;
		readonly term?: string;
	};
	readonly fbclid?: string;
	readonly adId?: string;
	readonly campaignId?: string;
	readonly raw: Record<string, unknown>;
}

export type NormalizedWebhookReplyKind =
	| "interactive_button"
	| "interactive_list"
	| "interactive_flow"
	| "template_button";

export interface NormalizedWebhookReaction {
	readonly emoji?: string;
	readonly targetProviderMessageId?: string;
	readonly removed: boolean;
}

export interface NormalizedWebhookMessage {
	readonly providerMessageId: string;
	readonly phoneNumberId?: string;
	readonly displayPhoneNumber?: string;
	readonly wabaId?: string;
	readonly from: string;
	readonly profileName?: string;
	readonly timestamp: string;
	readonly type: string;
	readonly body: string;
	readonly buttonId?: string;
	readonly buttonTitle?: string;
	readonly replyDescription?: string;
	readonly replyKind?: NormalizedWebhookReplyKind;
	readonly flowToken?: string;
	readonly flowResponse?: Record<string, unknown>;
	readonly flowResponseParseError?: string;
	readonly mediaId?: string;
	readonly media?: NormalizedWebhookMessageMedia;
	readonly reaction?: NormalizedWebhookReaction;
	// Provider message id this message quotes/replies to (WhatsApp `context.id`).
	// Present for any non-reaction message the customer sent as a threaded reply.
	readonly quotedProviderMessageId?: string;
	readonly referral?: NormalizedWebhookReferral;
	readonly raw: Record<string, unknown>;
}

export interface NormalizedWebhookStatus {
	readonly providerMessageId: string;
	readonly phoneNumberId?: string;
	readonly displayPhoneNumber?: string;
	readonly wabaId?: string;
	readonly recipientId?: string;
	readonly status: string;
	readonly timestamp?: string;
	readonly conversationId?: string;
	readonly conversationOriginType?: string;
	readonly conversationExpiration?: string;
	readonly errorCode?: string;
	readonly raw: Record<string, unknown>;
}

export interface NormalizedWebhookAccountAlert {
	readonly phoneNumberId?: string;
	readonly displayPhoneNumber?: string;
	readonly wabaId?: string;
	readonly alertCode?: string;
	readonly alertType?: string;
	readonly alertSeverity?: string;
	readonly alertStatus?: string;
	readonly timestamp: string;
	readonly raw: Record<string, unknown>;
}

export interface NormalizedWebhookEnvelope {
	readonly messages: readonly NormalizedWebhookMessage[];
	readonly statuses: readonly NormalizedWebhookStatus[];
	readonly accountAlerts: readonly NormalizedWebhookAccountAlert[];
}

export interface MetaTextSendPayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "text";
	readonly text: {
		readonly preview_url: boolean;
		readonly body: string;
	};
	// Threaded reply: when set, WhatsApp renders this message as a quote of
	// the referenced provider message id on the recipient's phone.
	readonly context?: {
		readonly message_id: string;
	};
}

export interface MetaReactionSendPayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "reaction";
	readonly reaction: {
		readonly message_id: string;
		readonly emoji: string;
	};
}

export interface MetaMediaSendPayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "image" | "video" | "document" | "audio";
	readonly [mediaType: string]: unknown; // index sig for dynamic key: "image" | "video" | "document" | "audio"
	// Threaded reply (see MetaTextSendPayload.context).
	readonly context?: {
		readonly message_id: string;
	};
}

export interface TemplateComponentParameter {
	readonly type:
		| "text"
		| "currency"
		| "date_time"
		| "image"
		| "document"
		| "video"
		| "payload"
		| "action";
	readonly text?: string;
	readonly payload?: string;
	readonly [key: string]: unknown;
}

export interface TemplateComponent {
	readonly type: "header" | "body" | "footer" | "button";
	readonly sub_type?:
		| "quick_reply"
		| "url"
		| "catalog"
		| "mpm"
		| "copy_code"
		| "flow"
		| "order_details"
		| "order_status";
	readonly index?: number;
	readonly parameters?: readonly TemplateComponentParameter[];
}

export interface MetaTemplateSendPayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "template";
	readonly template: {
		readonly name: string;
		readonly language: {
			readonly code: string;
		};
		readonly parameter_format?: "named" | "positional";
		readonly components?: readonly TemplateComponent[];
	};
}

// ---------------------------------------------------------------------------
// Interactive message types (buttons, list messages)
// ---------------------------------------------------------------------------

/** A reply button used in interactive button messages. */
export interface InteractiveReplyButton {
	readonly type: "reply";
	readonly reply: {
		readonly id: string;
		readonly title: string;
	};
}

/** A single row inside an interactive list section. */
export interface InteractiveListRow {
	readonly id: string;
	readonly title: string;
	readonly description?: string;
}

/** A section inside an interactive list message. */
export interface InteractiveListSection {
	readonly title?: string;
	readonly rows: readonly InteractiveListRow[];
}

/** Action block for button-type interactive messages. */
export interface InteractiveButtonAction {
	readonly buttons: readonly InteractiveReplyButton[];
}

/** Action block for list-type interactive messages. */
export interface InteractiveListAction {
	readonly button: string;
	readonly sections: readonly InteractiveListSection[];
}

/** Optional header for an interactive message. */
export interface InteractiveHeader {
	readonly type: "text" | "image" | "document" | "video";
	readonly text?: string;
	readonly image?: { readonly link: string };
	readonly document?: { readonly link: string; readonly filename?: string };
	readonly video?: { readonly link: string };
}

/** Body of an interactive message. */
export interface InteractiveBody {
	readonly text: string;
}

/** Optional footer for an interactive message. */
export interface InteractiveFooter {
	readonly text: string;
}

/** Full Meta WhatsApp Cloud API payload for interactive (button / list) messages. */
export interface MetaInteractiveSendPayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "interactive";
	readonly interactive: {
		readonly type: "button" | "list";
		readonly header?: InteractiveHeader;
		readonly body: InteractiveBody;
		readonly footer?: InteractiveFooter;
		readonly action: InteractiveButtonAction | InteractiveListAction;
	};
}

export interface MetaFlowInteractivePayload {
	readonly messaging_product: "whatsapp";
	readonly recipient_type: "individual";
	readonly to: string;
	readonly type: "interactive";
	readonly interactive: {
		readonly type: "flow";
		readonly header?: { readonly type: "text"; readonly text: string };
		readonly body: { readonly text: string };
		readonly footer?: { readonly text: string };
		action: {
			readonly name: "flow";
			readonly parameters: {
				readonly flow_message_version: "3";
				readonly flow_id: string;
				readonly flow_token: string;
				readonly flow_cta: string;
				readonly flow_action?: "navigate" | "data_exchange";
				readonly flow_action_payload?: Record<string, unknown>;
			};
		};
	};
}

export type MetaSendPayload =
	| MetaTextSendPayload
	| MetaReactionSendPayload
	| MetaTemplateSendPayload
	| MetaMediaSendPayload
	| MetaInteractiveSendPayload
	| MetaFlowInteractivePayload;

export interface MetaSendResponse {
	readonly contacts: readonly {
		readonly input?: string;
		readonly wa_id?: string;
	}[];
	readonly messages: readonly {
		readonly id: string;
		readonly message_status?: string;
	}[];
}

export const providerConstraints = {
	apiVersion: "v25.0",
	serviceWindowHours: 24,
	pairRateLimitSeconds: 6,
	defaultThroughputMessagesPerSecond: 80,
	eligibleUpgradeThroughputMessagesPerSecond: 1000,
} as const;

export interface ProviderApiVersionEnv {
	readonly WHATSAPP_META_API_VERSION?: string;
	readonly WHATSAPP_PROVIDER_API_VERSION?: string;
}

const normalizeProviderApiVersion = (value: string | undefined) => {
	const normalized = value?.trim();
	return normalized && normalized.length > 0 ? normalized : undefined;
};

export const resolveProviderApiVersion = (
	env: ProviderApiVersionEnv = process.env as ProviderApiVersionEnv,
): string =>
	normalizeProviderApiVersion(env.WHATSAPP_META_API_VERSION) ??
	normalizeProviderApiVersion(env.WHATSAPP_PROVIDER_API_VERSION) ??
	providerConstraints.apiVersion;

const asRecord = (value: unknown): Record<string, unknown> | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const asString = (value: unknown): string | undefined =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const asArray = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

const toIsoTimestamp = (value: unknown): string => {
	if (typeof value === "number") {
		return new Date(value * 1000).toISOString();
	}

	if (typeof value === "string" && /^\d+$/.test(value)) {
		return new Date(Number(value) * 1000).toISOString();
	}

	if (typeof value === "string") {
		const parsed = new Date(value);

		if (!Number.isNaN(parsed.getTime())) {
			return parsed.toISOString();
		}
	}

	return new Date().toISOString();
};

const getMessageReplyMetadata = (
	message: Record<string, unknown>,
):
	| {
			readonly buttonId?: string;
			readonly buttonTitle?: string;
			readonly replyDescription?: string;
			readonly replyKind: NormalizedWebhookReplyKind;
			readonly flowToken?: string;
			readonly flowResponse?: Record<string, unknown>;
			readonly flowResponseParseError?: string;
	  }
	| undefined => {
	const type = asString(message.type) ?? "unknown";

	if (type === "button") {
		const button = asRecord(message.button);
		const buttonId = asString(button?.payload);
		const buttonTitle = asString(button?.text);
		if (!buttonId && !buttonTitle) {
			return undefined;
		}
		return {
			buttonId,
			buttonTitle,
			replyKind: "template_button",
		};
	}

	if (type === "interactive") {
		const interactive = asRecord(message.interactive);
		const buttonReply = asRecord(interactive?.button_reply);
		if (buttonReply) {
			const buttonId = asString(buttonReply.id);
			const buttonTitle = asString(buttonReply.title);
			if (!buttonId && !buttonTitle) {
				return undefined;
			}
			return {
				buttonId,
				buttonTitle,
				replyKind: "interactive_button",
			};
		}

		const listReply = asRecord(interactive?.list_reply);
		if (listReply) {
			const buttonId = asString(listReply.id);
			const buttonTitle = asString(listReply.title);
			const replyDescription = asString(listReply.description);
			if (!buttonId && !buttonTitle) {
				return undefined;
			}
			return {
				buttonId,
				buttonTitle,
				replyDescription,
				replyKind: "interactive_list",
			};
		}

		const nfmReply = asRecord(interactive?.nfm_reply);
		if (
			asString(interactive?.type) === "nfm_reply" &&
			nfmReply &&
			asString(nfmReply.name) === "flow"
		) {
			const responseJson = asString(nfmReply.response_json);
			let flowResponse: Record<string, unknown> | undefined;
			let flowToken: string | undefined;
			let flowResponseParseError: string | undefined;

			if (responseJson) {
				try {
					const parsed = JSON.parse(responseJson) as unknown;
					const parsedRecord = asRecord(parsed);
					if (parsedRecord) {
						flowResponse = parsedRecord;
						flowToken = asString(parsedRecord.flow_token);
					} else {
						flowResponseParseError = "response_json_not_object";
					}
				} catch (error) {
					flowResponseParseError =
						error instanceof Error ? error.message : "invalid_response_json";
				}
			}

			return {
				replyKind: "interactive_flow",
				flowToken,
				flowResponse,
				flowResponseParseError,
			};
		}
	}

	return undefined;
};

const getMessageReaction = (
	message: Record<string, unknown>,
): NormalizedWebhookReaction | undefined => {
	if (asString(message.type) !== "reaction") {
		return undefined;
	}
	const reaction = asRecord(message.reaction);
	if (!reaction) {
		return { removed: false };
	}
	const emoji = typeof reaction.emoji === "string" ? reaction.emoji : undefined;
	return {
		emoji,
		targetProviderMessageId: asString(reaction.message_id),
		removed: emoji === "",
	};
};

/**
 * Provider message id of the message this one quotes/replies to, read from
 * WhatsApp's `context.id`. Reactions carry their own target via
 * `getMessageReaction`, so we skip them here to avoid double-attribution.
 */
const getQuotedContextMessageId = (
	message: Record<string, unknown>,
): string | undefined => {
	if (asString(message.type) === "reaction") {
		return undefined;
	}
	return asString(asRecord(message.context)?.id);
};

const getMessageBody = (message: Record<string, unknown>): string => {
	const type = asString(message.type) ?? "unknown";

	if (type === "text") {
		return asString(asRecord(message.text)?.body) ?? "";
	}

	if (type === "button") {
		return asString(asRecord(message.button)?.text) ?? "[button reply]";
	}

	if (type === "interactive") {
		const interactive = asRecord(message.interactive);
		const buttonReply = asRecord(interactive?.button_reply);
		const listReply = asRecord(interactive?.list_reply);
		const nfmReply = asRecord(interactive?.nfm_reply);

		if (asString(interactive?.type) === "nfm_reply" && nfmReply) {
			return asString(nfmReply.body) ?? "[flow reply]";
		}

		return (
			asString(buttonReply?.title) ??
			asString(listReply?.title) ??
			`[interactive:${asString(interactive?.type) ?? "unknown"}]`
		);
	}

	if (type === "reaction") {
		const emoji = asString(asRecord(message.reaction)?.emoji);

		return emoji ? `[reaction] ${emoji}` : "[reaction]";
	}

	if (type === "image" || type === "video" || type === "document") {
		const media = asRecord(message[type]);
		const caption = asString(media?.caption);
		return caption ? `[${type}] ${caption}` : `[${type} - no caption]`;
	}

	if (type === "audio") {
		return "[audio message]";
	}

	if (type === "sticker") {
		return "[sticker]";
	}

	if (type === "location") {
		const location = asRecord(message.location);
		const name = asString(location?.name);
		const lat = location?.latitude;
		const lng = location?.longitude;
		if (name) {
			return `[location] ${name}`;
		}
		if (lat !== undefined && lng !== undefined) {
			return `[location] ${lat},${lng}`;
		}
		return "[location]";
	}

	if (type === "unsupported") {
		const errors = asArray(message.errors);
		const firstError = asRecord(errors[0]);
		const errorData = asRecord(firstError?.error_data);
		const details =
			asString(errorData?.details) ?? asString(firstError?.details);
		return details ? `[unsupported] ${details}` : "[unsupported message]";
	}

	if (type === "system") {
		const system = asRecord(message.system);
		const body = asString(system?.body);
		return body ? `[system] ${body}` : "[system message]";
	}

	return `[${type} message]`;
};

const getMessageMedia = (
	message: Record<string, unknown>,
): NormalizedWebhookMessageMedia | undefined => {
	const type = asString(message.type);
	if (
		type !== "image" &&
		type !== "video" &&
		type !== "audio" &&
		type !== "document" &&
		type !== "sticker"
	) {
		return undefined;
	}
	const media = asRecord(message[type]);
	if (!media) {
		return undefined;
	}
	return {
		id: asString(media.id),
		mimeType: asString(media.mime_type),
		sha256: asString(media.sha256),
		caption: asString(media.caption),
		filename: asString(media.filename),
	};
};

const normalizeReferralUrlParams = (sourceUrl: string | undefined) => {
	const params: Record<string, string> = {};
	if (!sourceUrl) return params;
	try {
		const parsed = new URL(sourceUrl);
		for (const [key, value] of parsed.searchParams.entries()) {
			const normalizedKey = key.trim().toLowerCase();
			if (!normalizedKey || normalizedKey in params) continue;
			params[normalizedKey] = value;
		}
	} catch {
		return params;
	}
	return params;
};

export const normalizeWebhookReferral = (
	value: unknown,
): NormalizedWebhookReferral | undefined => {
	const referral = asRecord(value);
	if (!referral) return undefined;
	const welcomeMessage = asRecord(referral.welcome_message);
	const sourceUrl = asString(referral.source_url);
	const urlParams = normalizeReferralUrlParams(sourceUrl);
	return {
		sourceType: asString(referral.source_type),
		sourceId: asString(referral.source_id),
		ctwaClid: asString(referral.ctwa_clid),
		sourceUrl,
		headline: asString(referral.headline),
		body: asString(referral.body),
		mediaType: asString(referral.media_type),
		imageUrl: asString(referral.image_url),
		welcomeMessageText: asString(welcomeMessage?.text),
		urlParams,
		utm: {
			source: urlParams.utm_source,
			medium: urlParams.utm_medium,
			campaign: urlParams.utm_campaign,
			content: urlParams.utm_content,
			term: urlParams.utm_term,
		},
		fbclid: urlParams.fbclid,
		adId: urlParams.ad_id,
		campaignId: urlParams.campaign_id,
		raw: referral,
	};
};

const extractAccountAlertRecords = (
	value: Record<string, unknown> | null,
): Record<string, unknown>[] => {
	if (!value) {
		return [];
	}

	const fromAlerts = asArray(value.alerts)
		.map((item) => asRecord(item))
		.filter((item): item is Record<string, unknown> => item !== null);
	if (fromAlerts.length > 0) {
		return fromAlerts;
	}

	const fromAccountAlerts = asArray(value.account_alerts)
		.map((item) => asRecord(item))
		.filter((item): item is Record<string, unknown> => item !== null);
	if (fromAccountAlerts.length > 0) {
		return fromAccountAlerts;
	}

	const fieldLikeValue =
		asString(value.code) ||
		asString(value.alert_code) ||
		asString(value.type) ||
		asString(value.alert_type) ||
		asString(value.severity) ||
		asString(value.alert_severity) ||
		asString(value.status) ||
		asString(value.alert_status);

	if (fieldLikeValue) {
		return [value];
	}

	return [];
};

export const normalizeMetaRecipient = (recipient: string) => {
	const trimmed = recipient.trim();
	if (trimmed.startsWith("+")) {
		return trimmed;
	}

	return `+${trimmed.replace(/\D+/g, "")}`;
};

export const normalizeMetaTemplateLanguage = (language: string) =>
	language.replace(/-/g, "_");

export const buildMetaSendPayload = (input: {
	readonly to: string;
	readonly body: string;
	readonly sendMode:
		| "freeform"
		| "template"
		| "media"
		| "interactive"
		| "reaction";
	readonly templateName?: string;
	readonly reactionTargetProviderMessageId?: string;
	// Threaded reply target: provider message id to quote via `context`.
	// Applies to text and media sends only.
	readonly replyToProviderMessageId?: string;
	readonly templateLanguage?: string;
	readonly previewUrl?: boolean;
	readonly templateComponents?: readonly TemplateComponent[];
	readonly mediaUrl?: string;
	readonly mediaType?: "image" | "video" | "document" | "audio";
	readonly mediaCaption?: string;
	readonly mediaFilename?: string;
	readonly interactiveType?: "button" | "list" | "flow";
	readonly interactiveBody?: string;
	readonly interactiveHeader?: InteractiveHeader;
	readonly interactiveFooter?: InteractiveFooter;
	readonly interactiveButtons?: readonly {
		readonly id: string;
		readonly title: string;
	}[];
	readonly interactiveListSections?: readonly InteractiveListSection[];
	readonly interactiveListButtonLabel?: string;
	readonly flowId?: string;
	readonly flowToken?: string;
	readonly flowCta?: string;
	readonly flowAction?: "navigate" | "data_exchange";
	readonly flowActionPayload?: Record<string, unknown>;
	/** LTO coupon expiration date (Unix ms). When set, adds coupon_expiration_date to the template payload. */
	readonly ltoExpirationTimeMs?: number;
}): MetaSendPayload => {
	const to = normalizeMetaRecipient(input.to);

	// Threaded-reply context for text/media sends. Omitted when empty so we
	// never send `context: { message_id: "" }` (Meta would reject it).
	const replyTarget = input.replyToProviderMessageId?.trim();
	const replyContext = replyTarget
		? { context: { message_id: replyTarget } }
		: {};

	if (input.sendMode === "reaction") {
		const targetMessageId = input.reactionTargetProviderMessageId?.trim();
		if (!targetMessageId) {
			throw new Error("reaction_target_message_id_required");
		}
		return {
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to,
			type: "reaction",
			reaction: {
				message_id: targetMessageId,
				emoji: input.body,
			},
		};
	}

	if (input.sendMode === "template") {
		if (!input.templateName) {
			throw new Error("template_name_required");
		}

		return {
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to,
			type: "template",
			template: {
				name: input.templateName,
				language: {
					code: normalizeMetaTemplateLanguage(
						input.templateLanguage ?? "en_US",
					),
				},
				...(input.templateComponents && input.templateComponents.length > 0
					? { components: input.templateComponents }
					: {}),
				...(input.ltoExpirationTimeMs
					? {
							coupon_expiration_date: new Date(
								input.ltoExpirationTimeMs,
							).toISOString(),
						}
					: {}),
			},
		};
	}

	if (input.sendMode === "media") {
		if (!input.mediaUrl) {
			throw new Error("media_url_required");
		}
		if (!input.mediaType) {
			throw new Error("media_type_required");
		}

		const mediaObject: Record<string, string> = {
			link: input.mediaUrl,
		};
		if (input.mediaCaption) {
			mediaObject.caption = input.mediaCaption;
		}
		if (input.mediaFilename && input.mediaType === "document") {
			mediaObject.filename = input.mediaFilename;
		}

		return {
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to,
			type: input.mediaType,
			[input.mediaType]: mediaObject,
			...replyContext,
		} as MetaMediaSendPayload;
	}

	if (input.sendMode === "interactive") {
		if (!input.interactiveType) {
			throw new Error("interactive_type_required");
		}

		const bodyText = input.interactiveBody ?? input.body;

		if (input.interactiveType === "flow") {
			if (!input.flowId) {
				throw new Error("flow_id_required");
			}
			if (!input.flowToken) {
				throw new Error("flow_token_required");
			}

			if (input.interactiveHeader && input.interactiveHeader.type !== "text") {
				throw new Error("flow_header_text_required");
			}

			const header = input.interactiveHeader
				? {
						type: "text" as const,
						text: input.interactiveHeader.text ?? "",
					}
				: undefined;

			return {
				messaging_product: "whatsapp",
				recipient_type: "individual",
				to,
				type: "interactive",
				interactive: {
					type: "flow",
					body: { text: bodyText },
					...(header ? { header } : {}),
					...(input.interactiveFooter
						? { footer: input.interactiveFooter }
						: {}),
					action: {
						name: "flow",
						parameters: {
							flow_message_version: "3",
							flow_id: input.flowId,
							flow_token: input.flowToken,
							flow_cta: input.flowCta ?? "Open",
							...(input.flowAction ? { flow_action: input.flowAction } : {}),
							...(input.flowActionPayload
								? { flow_action_payload: input.flowActionPayload }
								: {}),
						},
					},
				},
			};
		}

		if (input.interactiveType === "button") {
			if (!input.interactiveButtons || input.interactiveButtons.length === 0) {
				throw new Error("interactive_buttons_required");
			}

			const action: InteractiveButtonAction = {
				buttons: input.interactiveButtons.map((btn) => ({
					type: "reply" as const,
					reply: { id: btn.id, title: btn.title },
				})),
			};

			const interactive: MetaInteractiveSendPayload["interactive"] = {
				type: "button",
				body: { text: bodyText },
				action,
				...(input.interactiveHeader ? { header: input.interactiveHeader } : {}),
				...(input.interactiveFooter ? { footer: input.interactiveFooter } : {}),
			};

			return {
				messaging_product: "whatsapp",
				recipient_type: "individual",
				to,
				type: "interactive",
				interactive,
			};
		}

		// list type
		if (
			!input.interactiveListSections ||
			input.interactiveListSections.length === 0
		) {
			throw new Error("interactive_list_sections_required");
		}

		const action: InteractiveListAction = {
			button: input.interactiveListButtonLabel ?? "View options",
			sections: input.interactiveListSections.map((section) => ({
				...(section.title ? { title: section.title } : {}),
				rows: section.rows.map((row) => ({
					id: row.id,
					title: row.title,
					...(row.description ? { description: row.description } : {}),
				})),
			})),
		};

		const interactive: MetaInteractiveSendPayload["interactive"] = {
			type: "list",
			body: { text: bodyText },
			action,
			...(input.interactiveHeader ? { header: input.interactiveHeader } : {}),
			...(input.interactiveFooter ? { footer: input.interactiveFooter } : {}),
		};

		return {
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to,
			type: "interactive",
			interactive,
		};
	}

	return {
		messaging_product: "whatsapp",
		recipient_type: "individual",
		to,
		type: "text",
		text: {
			preview_url: input.previewUrl ?? true,
			body: input.body,
		},
		...replyContext,
	};
};

export const parseMetaSendResponse = (
	value: unknown,
): MetaSendResponse | null => {
	const payload =
		typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;

	if (!payload) {
		return null;
	}

	const contacts = Array.isArray(payload.contacts)
		? payload.contacts
				.map((entry) =>
					typeof entry === "object" && entry !== null && !Array.isArray(entry)
						? {
								input:
									typeof (entry as Record<string, unknown>).input === "string"
										? ((entry as Record<string, unknown>).input as string)
										: undefined,
								wa_id:
									typeof (entry as Record<string, unknown>).wa_id === "string"
										? ((entry as Record<string, unknown>).wa_id as string)
										: undefined,
							}
						: null,
				)
				.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
		: [];

	const messages = Array.isArray(payload.messages)
		? payload.messages
				.map((entry) => {
					if (
						typeof entry !== "object" ||
						entry === null ||
						Array.isArray(entry)
					) {
						return null;
					}

					const record = entry as Record<string, unknown>;
					return typeof record.id === "string"
						? {
								id: record.id,
								message_status:
									typeof record.message_status === "string"
										? record.message_status
										: undefined,
							}
						: null;
				})
				.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
		: [];

	if (messages.length === 0) {
		return null;
	}

	return {
		contacts,
		messages,
	};
};
export const extractMetaWebhookSignals = (
	input: WebhookEnvelope,
): NormalizedWebhookEnvelope => {
	const messages: NormalizedWebhookMessage[] = [];
	const statuses: NormalizedWebhookStatus[] = [];
	const accountAlerts: NormalizedWebhookAccountAlert[] = [];

	for (const entry of input.entry) {
		for (const change of entry.changes) {
			const value = asRecord(change.value);
			const metadata = asRecord(value?.metadata);
			const contacts = asArray(value?.contacts);

			for (const item of asArray(value?.messages)) {
				const message = asRecord(item);

				if (!message) {
					continue;
				}

				const providerMessageId = asString(message.id);
				const from = asString(message.from);

				if (!providerMessageId || !from) {
					continue;
				}

				const matchingContact =
					contacts.find(
						(contact) => asString(asRecord(contact)?.wa_id) === from,
					) ?? contacts[0];

				const contactProfile = asRecord(asRecord(matchingContact)?.profile);

				const media = getMessageMedia(message);
				const reaction = getMessageReaction(message);
				const referral = normalizeWebhookReferral(message.referral);
				const replyMetadata = getMessageReplyMetadata(message);
				const quotedProviderMessageId = getQuotedContextMessageId(message);
				messages.push({
					providerMessageId,
					phoneNumberId: asString(metadata?.phone_number_id),
					displayPhoneNumber: asString(metadata?.display_phone_number),
					wabaId: entry.id,
					from,
					profileName: asString(contactProfile?.name),
					timestamp: toIsoTimestamp(message.timestamp),
					type: asString(message.type) ?? "unknown",
					body: getMessageBody(message),
					buttonId: replyMetadata?.buttonId,
					buttonTitle: replyMetadata?.buttonTitle,
					replyDescription: replyMetadata?.replyDescription,
					replyKind: replyMetadata?.replyKind,
					flowToken: replyMetadata?.flowToken,
					flowResponse: replyMetadata?.flowResponse,
					flowResponseParseError: replyMetadata?.flowResponseParseError,
					mediaId: media?.id,
					media,
					reaction,
					quotedProviderMessageId,
					referral,
					raw: message,
				});
			}

			for (const item of asArray(value?.statuses)) {
				const status = asRecord(item);

				if (!status) {
					continue;
				}

				const providerMessageId = asString(status.id);

				if (!providerMessageId) {
					continue;
				}

				const errorCode = asString(asRecord(asArray(status.errors)[0])?.code);
				const conversation = asRecord(status.conversation);
				const origin = asRecord(conversation?.origin);

				statuses.push({
					providerMessageId,
					phoneNumberId: asString(metadata?.phone_number_id),
					displayPhoneNumber: asString(metadata?.display_phone_number),
					wabaId: entry.id,
					recipientId: asString(status.recipient_id),
					status: asString(status.status) ?? "unknown",
					timestamp: status.timestamp
						? toIsoTimestamp(status.timestamp)
						: undefined,
					conversationId: asString(conversation?.id),
					conversationOriginType: asString(origin?.type),
					conversationExpiration: asString(conversation?.expiration_timestamp),
					errorCode,
					raw: status,
				});
			}

			if (change.field === "account_alerts") {
				for (const alert of extractAccountAlertRecords(value)) {
					accountAlerts.push({
						phoneNumberId: asString(metadata?.phone_number_id),
						displayPhoneNumber: asString(metadata?.display_phone_number),
						wabaId: entry.id,
						alertCode: asString(alert.code) ?? asString(alert.alert_code),
						alertType: asString(alert.type) ?? asString(alert.alert_type),
						alertSeverity:
							asString(alert.severity) ?? asString(alert.alert_severity),
						alertStatus: asString(alert.status) ?? asString(alert.alert_status),
						timestamp: toIsoTimestamp(
							alert.timestamp ?? value?.timestamp ?? new Date().toISOString(),
						),
						raw: alert,
					});
				}
			}
		}
	}

	return {
		messages,
		statuses,
		accountAlerts,
	};
};
export const summarizeWebhookEnvelope = (input: WebhookEnvelope) => {
	const normalized = extractMetaWebhookSignals(input);
	const firstField = input.entry[0]?.changes[0]?.field;
	const changeCount = input.entry.reduce(
		(total, current) => total + current.changes.length,
		0,
	);
	const topic =
		normalized.messages.length > 0
			? "messages"
			: normalized.statuses.length > 0
				? "message_status"
				: normalized.accountAlerts.length > 0
					? "account_alerts"
					: typeof firstField === "string" && firstField.length > 0
						? firstField
						: "unknown";

	return {
		object: input.object,
		entries: input.entry.length,
		changeCount,
		topic,
		messageCount:
			normalized.messages.length > 0
				? normalized.messages.length
				: topic === "messages"
					? changeCount
					: 0,
		statusCount: normalized.statuses.length,
	};
};
