import type { CampaignMetadataV1 } from "./campaigns";

export type ConversationStatus =
	| "open"
	| "pending"
	| "needs_template"
	| "resolved";
export type AssignmentStatus = "unassigned" | "assigned" | "escalated";
export type MessageDirection = "inbound" | "outbound" | "internal";
export type DeliveryStatus =
	| "draft"
	| "queued"
	| "accepted"
	| "sent"
	| "delivered"
	| "read"
	| "failed";
export type SendMode = "freeform" | "template" | "interactive" | "media";
export type TemplateCategory = "marketing" | "utility" | "authentication";
export type SubscriberStatus =
	| "subscribed"
	| "unsubscribed"
	| "pending"
	| "blocked";
export type ContactConsentState = "unknown" | "opted_in" | "opted_out";
export type Tone = "neutral" | "success" | "warning" | "danger" | "accent";
export type QuickActionTone = "neutral" | "success" | "warning" | "danger";
export type CampaignStatus =
	| "draft"
	| "scheduled"
	| "running"
	| "paused"
	| "completed";
export type JourneyStatus = "draft" | "active" | "paused";
export type RuntimeEnvironment = "development" | "preview" | "production";
export type WebhookMode = "supabase";
export type WebhookProcessingStatus =
	| "received"
	| "validated"
	| "queued"
	| "processed"
	| "failed"
	| "dead_letter";
export type OutboxJobStatus =
	| "pending"
	| "running"
	| "completed"
	| "failed"
	| "cancelled"
	| "rate_limited"
	// BORD-1089: terminal state for exhausted / non-retryable jobs.
	| "dead_letter";
export type AccountAlertSeverity =
	| "critical"
	| "high"
	| "medium"
	| "low"
	| "info";
export type AccountAlertStatus = "open" | "acknowledged" | "resolved";

export interface Operator {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly avatar?: string;
	readonly role: "admin" | "manager" | "agent" | "analyst";
}

export interface Tag {
	readonly id: string;
	readonly label: string;
	readonly tone: Tone;
}

export interface Note {
	readonly id: string;
	readonly authorName: string;
	readonly createdAt: string;
	readonly body: string;
}

/**
 * Per-message CTWA (click-to-WhatsApp) ad referral. Rides on the specific
 * inbound message a customer sent after tapping an ad, so the inbox can render
 * an inline orange box at the exact point a customer RETURNED via a subsequent
 * ad — distinct from the single top-of-thread card, which is pinned to the
 * first (origin) ad. Mirrors the `payload.ctwaReferral` persisted on inbound
 * message rows.
 */
export interface MessageCtwaReferral {
	readonly sourceType?: string;
	readonly sourceId?: string;
	/**
	 * WhatsApp webhook `messages[].referral.ctwa_clid`; used for Business
	 * Messaging CAPI attribution.
	 */
	readonly ctwaClid?: string;
	readonly sourceUrl?: string;
	readonly headline?: string;
	readonly body?: string;
	readonly mediaType?: string;
	readonly imageUrl?: string;
	readonly welcomeMessageText?: string;
	readonly firstSeenAt?: string;
}

export interface Message {
	readonly id: string;
	readonly direction: MessageDirection;
	readonly deliveryStatus: DeliveryStatus;
	readonly sendMode?: SendMode;
	readonly authorLabel: string;
	readonly body: string;
	readonly createdAt: string;
	readonly providerMessageId?: string;
	readonly templateName?: string;
	readonly meta?: {
		readonly errorCode?: string;
		readonly interactiveReplyId?: string;
		readonly interactiveReplyTitle?: string;
		readonly interactiveReplyDescription?: string;
		readonly templateHeaderMediaId?: string;
		readonly templateButtons?: readonly {
			readonly type?: string;
			readonly text: string;
		}[];
		readonly mediaType?: string;
		readonly clientMessageId?: string;
		readonly client_message_id?: string;
		/** Draft row that produced this outbound message, when it came from GB-Agent / Response AI. */
		readonly sourceDraftId?: string;
		/** True when the outbound was authored by, or materially derived from, an AI draft. */
		readonly aiGenerated?: boolean;
		readonly replyKind?: string;
		readonly flowResponseRedacted?: Record<string, unknown>;
		readonly flowResponseParseError?: string;
		readonly deletedAt?: string;
		readonly deletedBy?: string;
		readonly reactionTargetProviderMessageId?: string;
		readonly reactionEmoji?: string;
		// Provider message id of the message this one quotes/replies to
		// (WhatsApp `context.id` inbound, or the operator's staged reply
		// target outbound). Resolved to a quoted preview at render time.
		readonly quotedProviderMessageId?: string;
		readonly ctwaReferral?: MessageCtwaReferral;
		// BORD-414: error info for WhatsApp `unsupported` message types
		// (Cloud API code 131051) — rendered as a descriptive placeholder.
		readonly unsupported?: {
			/** Provider-reported original subtype, e.g. `video_note`. */
			readonly type?: string;
			readonly code?: number;
			readonly details?: string;
		};
	};
	// BORD-342: inbound media (image/video/audio/document/sticker).
	readonly media?: {
		readonly type: "image" | "video" | "audio" | "document" | "sticker";
		readonly url?: string;
		readonly s3Key?: string;
		readonly mimeType?: string;
		readonly sha256?: string;
		readonly caption?: string;
		readonly filename?: string;
		readonly sizeBytes?: number;
		// BORD-CLS: intrinsic pixel dimensions, when known, so the inbox bubble
		// can reserve the correct aspect-ratio box BEFORE the image loads and
		// avoid layout shift. Optional — the client falls back to a default
		// ratio and captures natural dimensions on first load when absent.
		readonly width?: number;
		readonly height?: number;
	};
}

export interface Contact {
	readonly id: string;
	readonly externalReferenceId: string;
	readonly name: string;
	readonly phoneNumber: string;
	readonly email?: string;
	readonly locale: string;
	readonly subscriberStatus: SubscriberStatus;
	readonly consentState?: ContactConsentState;
	readonly avatarUrl?: string | null;
	readonly waId?: string | null;
	readonly totalOrders: number;
	readonly lifetimeValue: number;
	readonly lastInboundAt?: string;
	readonly lastOutboundAt?: string;
	// BORD-347: presence — last time we saw any inbound signal from the contact.
	// Bumped on inbound webhook; used to derive online/last-seen at query time.
	readonly lastSeenAt?: string | null;
	readonly notes: readonly Note[];
	readonly tags: readonly Tag[];
}

export interface Template {
	readonly id: string;
	readonly name: string;
	readonly prettyName?: string | null;
	readonly category: TemplateCategory;
	readonly locale: string;
	readonly status: "approved" | "pending" | "rejected" | "paused";
	readonly variables: readonly string[];
	readonly preview: string;
	readonly lastSyncedAt: string;
	readonly workspaceDisplayOrder?: number | null;
	readonly workspaceHidden?: boolean;
	readonly components?: readonly Record<string, unknown>[]; // raw Meta components JSONB
}

export interface QuickAction {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly tone: QuickActionTone;
	readonly templateId?: string;
}

export interface Campaign {
	/** Read-only provenance flag; batch identifiers never leave storage. */
	readonly isCustomBatch?: boolean;
	readonly id: string;
	readonly name: string;
	readonly audience: string;
	readonly status: CampaignStatus;
	readonly sendStartAt?: string;
	readonly messageTemplate: string;
	readonly queuedCount?: number;
	readonly sentCount: number;
	readonly deliveredCount: number;
	readonly readCount: number;
	readonly failedCount: number;
	readonly metadata?: CampaignMetadataV1;
	readonly autoArchiveAfterHours?: number | null;
}

export interface Journey {
	readonly id: string;
	readonly name: string;
	readonly trigger: string;
	readonly version: number;
	readonly status: JourneyStatus;
	readonly lastPublishedAt?: string;
}

export interface ConversationCampaignSummary {
	readonly id: string;
	readonly name: string;
}

export interface ConversationChannelSummary {
	readonly id: string;
	readonly provider: ChannelProvider;
	readonly displayName?: string;
}

export interface ConversationGroupSummary {
	readonly id?: string;
	readonly name?: string;
	readonly participantCount?: number;
	readonly inviteLink?: string;
}

export interface ConversationAttributionSummary {
	readonly provider: "meta_whatsapp_cloud";
	readonly sourceType?: string;
	readonly sourceId?: string;
	readonly ctwaClid?: string | null;
	readonly sourceUrl?: string;
	readonly headline?: string;
	readonly mediaType?: string;
	readonly firstSeenAt?: string;
	/** Cleaned, operator-readable copy of the ad body (preview, ≤500 chars). */
	readonly adBodyPreview?: string | null;
	/** Optional thumbnail/preview image URL captured from the referral. */
	readonly imageUrl?: string | null;
	/** CTWA welcome message text, if Meta sent one with the referral. */
	readonly welcomeMessageText?: string | null;
	/**
	 * BORD-405: Meta Marketing API enrichment fields. Populated by the
	 * `ctwa.attribution.enrich` worker; null until the first successful run.
	 */
	readonly enrichmentStatus?: "pending" | "enriched" | "failed" | "unavailable";
	readonly enrichmentAttemptedAt?: string | null;
	readonly enrichmentError?: string | null;
	readonly metaAdId?: string | null;
	readonly metaAdName?: string | null;
	readonly metaAdsetId?: string | null;
	readonly metaAdsetName?: string | null;
	readonly metaCampaignId?: string | null;
	readonly metaCampaignName?: string | null;
	readonly creativeId?: string | null;
	readonly creativeName?: string | null;
	readonly utmSource?: string | null;
	readonly utmMedium?: string | null;
	readonly utmCampaign?: string | null;
	readonly utmContent?: string | null;
	readonly utmTerm?: string | null;
	readonly fbclid?: string | null;
}

export interface ConversationReviewState {
	readonly id: string;
	readonly assignedBy: string;
	readonly assignedAt: string;
	readonly closedBy?: string | null;
	readonly closedAt?: string | null;
	readonly noteId?: string | null;
}

export interface TravioPracticeLink {
	readonly travioPraticaId: string;
	readonly travioUrl: string;
}

/**
 * A single past or quoted trip, compacted from UDB reservations for operator
 * display and prompt grounding. Never carries surnames, document numbers, tax
 * codes, addresses, or raw UDB rows — only the bounded fields below.
 */
export interface TravelContextTrip {
	readonly reservationId?: string;
	readonly destination?: string;
	readonly departureDate?: string;
	readonly returnDate?: string;
	readonly month?: number;
	readonly season?: string;
	readonly paxCount?: number;
	readonly priceGross?: number;
	readonly priceNet?: number;
	readonly pricePerPax?: number;
	/** Travio reservation status code: 0 quote, 3 confirmed booking. */
	readonly status?: number;
	readonly statusName?: string;
	readonly services?: readonly string[];
}

/**
 * Compact, prompt-safe travel/customer context derived from UDB (Travio) plus
 * Switchbord Flow events and metadata. Sourced from a server-only snapshot
 * table; only the selected-conversation direct hydration ever attaches it.
 * Must never include raw Flow/UDB payloads, document numbers, tax codes, full
 * addresses, or unmasked phone numbers.
 */
export interface CustomerTravelContext {
	readonly version: "gb_travel_context_v1";
	readonly clientMasterDataId?: string;
	readonly party?: {
		readonly typicalPaxCount?: number;
		readonly adultsCount?: number;
		readonly childrenCount?: number;
		readonly childrenAges?: readonly number[];
		readonly familyMembers?: readonly {
			readonly firstName?: string;
			readonly role?: "adult" | "child" | "unknown";
			readonly age?: number | null;
		}[];
		readonly confidence?: "high" | "medium" | "low";
	};
	readonly preferences?: {
		readonly historicalDestinations?: readonly string[];
		readonly confirmedDestinations?: readonly string[];
		readonly quotedDestinations?: readonly string[];
		readonly flowDestinations?: readonly string[];
		readonly flowNotes?: string;
		readonly preferredMonths?: readonly number[];
		readonly seasonality?: readonly string[];
	};
	readonly history?: {
		readonly reservationsCount?: number;
		readonly confirmedCount?: number;
		readonly quotedCount?: number;
		readonly cancelledCount?: number;
		readonly lastConfirmedTrip?: TravelContextTrip;
		readonly recentQuotes?: readonly TravelContextTrip[];
	};
	readonly commercial?: {
		readonly ltvNet?: number;
		readonly avgConfirmedGross?: number;
		readonly avgConfirmedNet?: number;
		readonly avgConfirmedPerPax?: number;
		readonly lastGross?: number;
		readonly lastPerPax?: number;
		readonly budgetSignals?: readonly string[];
	};
	readonly operatorHighlights?: readonly string[];
	readonly promptSummary?: string;
}

export interface ConversationClientContext {
	readonly provider: "travio";
	readonly campaignId?: string;
	readonly campaignRecipientId?: string;
	readonly contactId: string;
	readonly practices: readonly TravioPracticeLink[];
	readonly source: "identity_resolution" | "udb_travel_context";
	readonly snapshotAt: string;
	readonly travel?: CustomerTravelContext;
}

export interface ContactContextRow {
	readonly id: string;
	readonly key: string;
	readonly label: string;
	readonly value: string;
	readonly fieldType: "text" | "number" | "email" | "url" | "date" | "select";
	readonly source: "custom_field";
	readonly sortOrder: number;
}

export interface ConversationGbAgentDraftSummary {
	readonly id: string;
	readonly status: "ready" | "human_review";
	readonly proposedAt: string;
}

/** A durable, currently active inbox flag matched by an inbound chat message. */
export interface ConversationFlag {
	readonly id: string;
	readonly ruleId: string;
	readonly matchText: string;
	readonly color: "amber" | "rose" | "violet" | "sky" | "emerald";
	readonly behavior: "send_to_top";
	readonly activatedAt: string;
}

/**
 * AI "needs a reply" triage (Settings → Inbox). The worker stores the answer
 * for the conversation's latest message; the inbox shows a "!" while
 * `needsReply` is true and `messageId` is still the latest message.
 */
export interface ConversationReplyTriage {
	readonly needsReply: boolean;
	/** The latest message when this was decided. */
	readonly messageId: string;
	/** Its createdAt: a message newer than this hides the ! until re-checked. */
	readonly messageCreatedAt: string;
	/** Short explanation from the model, if any. */
	readonly reason?: string | null;
	readonly classifiedAt: string;
}

export interface Conversation {
	readonly id: string;
	readonly contact: Contact;
	readonly channel: ConversationChannelSummary;
	readonly subject: string;
	readonly assignmentStatus: AssignmentStatus;
	readonly status: ConversationStatus;
	readonly assignee?: Operator;
	readonly assignees?: readonly Operator[];
	readonly queue: string;
	readonly unreadCount: number;
	/** Time of the last message of any kind (display, 24h window). */
	readonly lastMessageAt: string;
	/**
	 * Inbox sort key (conversations.inbox_sort_at): time of the latest message
	 * that is not a campaign send. Only sent when the server runs with
	 * INBOX_SORT_KEY=inbox_sort_at; undefined = order by lastMessageAt. null =
	 * no inbox activity yet (for example created by a campaign send): listed
	 * after every other conversation. See inbox-campaign-sends.ts.
	 */
	readonly inboxSortAt?: string | null;
	readonly campaign?: ConversationCampaignSummary | null;
	readonly attribution?: ConversationAttributionSummary | null;
	readonly review?: ConversationReviewState | null;
	readonly gbAgentDraft?: ConversationGbAgentDraftSummary | null;
	readonly activeFlags?: readonly ConversationFlag[];
	readonly replyTriage?: ConversationReplyTriage | null;
	readonly clientContext?: ConversationClientContext | null;
	readonly contactContextRows?: readonly ContactContextRow[] | null;
	readonly isGroup?: boolean;
	readonly group?: ConversationGroupSummary | null;
	readonly serviceWindowClosesAt: string;
	readonly serviceWindowState: "open" | "template_only";
	readonly draftError?: string;
	readonly tags: readonly Tag[];
	readonly notes: readonly Note[];
	readonly quickActions: readonly QuickAction[];
	readonly messages: readonly Message[];
	// BORD-139: SLA tracking
	readonly slaDeadline?: string;
	readonly slaBreached?: boolean;
	readonly slaFirstResponseAt?: string;
	// BORD-346: conversation actions — pin / mute / close.
	readonly pinnedAt?: string | null;
	readonly mutedUntil?: string | null;
	/** Pause Robot — GBCA/agent silence. null/off; ISO timed; "infinity" full stop. */
	readonly robotPausedUntil?: string | null;
	readonly closedAt?: string | null;
	readonly archivedAt?: string | null;
}

export interface RuntimeStatus {
	readonly buildVersion: string;
	readonly environment: RuntimeEnvironment;
	readonly providerApiVersion: string;
	readonly webhookMode: WebhookMode;
	readonly queueBacklog: number;
	readonly failedWebhookCount: number;
	readonly activeCampaigns: number;
	readonly providerLatencyMsP50: number;
	readonly providerLatencyMsP95: number;
}

export interface WorkspaceContext {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly locale: string;
	readonly timezone: string;
}

export type WorkspaceMemberRole =
	| "owner"
	| "admin"
	| "billing"
	| "user"
	| "member";

export type CanonicalWorkspaceMemberRole = WorkspaceMemberRole;

export type WorkspaceInviteStatus =
	| "pending"
	| "accepted"
	| "revoked"
	| "expired";

export type WorkspaceProvisioningMode =
	| "allowlist"
	| "first_claim"
	| "invite_only";

export interface WorkspaceMemberSummary {
	readonly userId: string;
	readonly email: string;
	readonly role: WorkspaceMemberRole;
	readonly joinedAt: string;
	readonly firstName: string;
	readonly lastName: string;
	readonly displayName: string;
}

/**
 * Email delivery status as reported by Resend.
 *   null        — email not yet attempted (e.g. send skipped due to missing RESEND_API_KEY)
 *   queued      — Resend accepted the send request (got an email ID back)
 *   send_failed — our call to Resend returned an error
 *   sent        — Resend's MTA dispatched the message
 *   delivered   — recipient MTA confirmed delivery
 *   delivery_delayed — temporary soft bounce, Resend retrying
 *   bounced     — hard bounce (bad address / rejected)
 *   complained  — spam complaint
 */
export type InviteEmailStatus =
	| "queued"
	| "send_failed"
	| "sent"
	| "delivered"
	| "delivery_delayed"
	| "bounced"
	| "complained";

export interface WorkspaceInviteSummary {
	readonly id: string;
	readonly email: string;
	readonly role: WorkspaceMemberRole;
	readonly status: WorkspaceInviteStatus;
	readonly createdAt: string;
	readonly expiresAt?: string;
	/** Resend email ID (re_xxx) — present once a send was attempted. */
	readonly emailProviderId?: string;
	/** Delivery status from Resend. Null = never attempted. */
	readonly emailStatus?: InviteEmailStatus;
	/** Human-readable error when emailStatus is send_failed or bounced. */
	readonly emailError?: string;
}

export interface WorkspaceAccessSettings {
	readonly provisioningMode: WorkspaceProvisioningMode;
	readonly members: readonly WorkspaceMemberSummary[];
	readonly invites: readonly WorkspaceInviteSummary[];
}

export interface OperatorAccessState {
	readonly status: "active" | "pending_access" | "no_workspace";
	readonly workspace?: WorkspaceContext;
	readonly role?: WorkspaceMemberRole;
	readonly provisioningMode?: WorkspaceProvisioningMode;
	readonly nextStep: string;
}

export type ChannelProvider = "meta_whatsapp_cloud" | "website_widget";

export interface WebsiteWidgetChannelSummary {
	readonly id?: string;
	readonly channelId?: string;
	readonly workspaceId?: string;
	readonly slug: string;
	readonly isEnabled: boolean;
	readonly allowedOrigins: readonly string[];
	readonly theme: Record<string, unknown>;
	readonly settings: Record<string, unknown>;
	readonly forms?: Record<string, unknown>;
	readonly identityMode?: "off" | "signed_hmac" | "signed_jwt";
	readonly identityRequired?: boolean;
	readonly identityIssuer?: string;
	readonly identityAudience?: string;
	readonly identityTokenTtlSeconds?: number;
	readonly createdAt?: string;
	readonly updatedAt?: string;
}

export interface ChannelSettingsSummary {
	readonly id: string;
	readonly provider: ChannelProvider;
	readonly providerAccountId?: string;
	readonly channelType: "test" | "production";
	readonly displayName: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
	readonly phoneNumberE164: string;
	readonly qualityRating?: string;
	readonly throughputTier?: string;
	readonly isActive: boolean;
	readonly isDefault?: boolean;
	readonly createdAt?: string;
	readonly updatedAt?: string;
	readonly websiteWidget?: WebsiteWidgetChannelSummary;
	readonly autoReplyMode?: "off" | "draft" | "auto_send";
	readonly autoReplyAgentId?: string | null;
	// BORD-369: MM API settings
	readonly marketingSendMode: "cloud_api" | "mm_api" | "mm_api_strict";
	readonly mmApiTosSigned: boolean;
	readonly mmApiTosSignedAt: string | null;
	readonly mmApiMessageActivitySharing: boolean;
}

export interface CustomerDataSettings {
	readonly retentionWindowDays: number;
	readonly exportCadence: "daily" | "weekly" | "monthly";
	readonly deletionRequestEmail: string;
	readonly piiAccess: "restricted" | "standard";
	readonly allowCsvExports: boolean;
}

export interface BillingSettings {
	readonly planName: string;
	readonly billingEmail: string;
	readonly billingInterval: "monthly" | "annual";
	readonly invoiceReference: string;
	readonly purchaseOrderNumber: string;
	readonly taxId: string;
	readonly businessName: string;
	readonly taxCode: string;
	readonly addressLine1: string;
	readonly addressLine2: string;
	readonly city: string;
	readonly region: string;
	readonly postalCode: string;
	readonly country: string;
	readonly stripeCustomerId: string;
	readonly stripeSubscriptionId: string;
	readonly stripeSubscriptionStatus: string;
	readonly stripePriceId: string;
	readonly stripeCurrentPeriodEnd: string;
	readonly lastInvoiceUrl: string;
	readonly lastInvoicePdfUrl: string;
	readonly lastInvoiceStatus: string;
	readonly billingPortalEnabled: boolean;
}

export interface DeveloperEndpoint {
	readonly id: string;
	readonly label: string;
	readonly kind: "app" | "api" | "webhook" | "docs";
	readonly purpose: string;
	readonly url: string;
}

export type CredentialSource = "environment" | "vault" | "missing";
export type CredentialValidationStatus = "unknown" | "valid" | "invalid";
export type CredentialManager = "platform" | "workspace";

export interface WhatsappProviderAccount {
	readonly id: string;
	readonly workspaceId: string;
	readonly provider: "meta_whatsapp_cloud";
	readonly wabaId: string;
	readonly displayName?: string;
	readonly credentialSecretKind?: WabaTokenSecretKind;
	readonly isDefault: boolean;
	readonly isActive: boolean;
	readonly metadata: Record<string, unknown>;
	readonly createdAt?: string;
	readonly updatedAt?: string;
}

export type WorkspaceSecretKind =
	| "meta-access-token"
	| "webhook-signing-secret"
	| "meta-verify-token"
	// LLM providers
	| "openai-api-key"
	| "anthropic-api-key"
	| "openrouter-api-key"
	// Voice / conversational AI (BORD-322)
	| "elevenlabs-api-key"
	| "groq-api-key"
	// External agent connectors
	| "gb-agent-tool-surface-token"
	// Wildix WMS click-to-call integration
	| "wildix-wms-token"
	// Website widget verified identity (BORD-602)
	| "widget-identity-secret"
	// Meta Marketing API / ads token (BORD-849)
	| "meta-ads-token"
	// Embedded Signup phone 2FA PIN (Tech Provider onboarding)
	| "meta-phone-pin"
	// Additional per-WABA access-token slots (Wave 3 multi-WABA token
	// resolution). The default provider account uses "meta-access-token";
	// additional WABAs in the same workspace each claim one of these slots,
	// pointed to by whatsapp_provider_accounts.credential_secret_kind.
	| "meta-access-token-2"
	| "meta-access-token-3"
	| "meta-access-token-4"
	| "meta-access-token-5"
	| "meta-access-token-6"
	| "meta-access-token-7"
	| "meta-access-token-8";

/**
 * Secret kinds that can hold a WABA's Meta access token: the workspace-default
 * "meta-access-token" plus the per-WABA slot kinds. A provider account's
 * credentialSecretKind is always one of these.
 */
export type WabaTokenSecretKind = Extract<
	WorkspaceSecretKind,
	| "meta-access-token"
	| "meta-access-token-2"
	| "meta-access-token-3"
	| "meta-access-token-4"
	| "meta-access-token-5"
	| "meta-access-token-6"
	| "meta-access-token-7"
	| "meta-access-token-8"
>;

export type CredentialValidationDetails = {
	readonly endpoint?: string;
	readonly phone_number_id?: string;
	readonly response_code?: number;
	readonly error_type?: string;
	readonly verified_name?: string;
	readonly display_phone_number?: string;
	readonly checked_at?: string;
};

export interface CredentialStatus {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly configured: boolean;
	readonly source: CredentialSource;
	readonly managedBy: CredentialManager;
	readonly maskedValue?: string;
	readonly lastValidatedAt?: string;
	readonly validationStatus: CredentialValidationStatus;
	readonly lastErrorCode?: string;
	readonly errorMessage?: string;
	readonly validationDetails?: CredentialValidationDetails;
}

export interface IntegrationInstall {
	readonly id: string;
	readonly name: string;
	readonly category: "crm" | "provider" | "marketing" | "support";
	readonly status: "configured" | "attention" | "planned";
	readonly enabled: boolean;
	readonly endpointUrl: string;
	readonly notes: string;
}

export interface DeveloperSettings {
	readonly endpoints: readonly DeveloperEndpoint[];
	readonly credentials: readonly CredentialStatus[];
	readonly integrations: readonly IntegrationInstall[];
}

export interface SetupChecklistItem {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly complete: boolean;
	readonly actionLabel?: string;
}

/**
 * How the workspace's default number was connected: "manual" (its own Meta
 * app, token, verify token and App Secret) or "embedded_signup" (Switchbord's
 * Meta app: Switchbord stores the token and verify token, and its App Secret
 * signs the webhooks). Read from server-written audit rows only.
 */
export type OnboardingMethod = "manual" | "embedded_signup";

/**
 * `audit_logs.action` the Embedded Signup exchange writes for the number it
 * imported (`resource_id` = phone number id, `metadata.source` =
 * "embedded_signup"). Server-only: members cannot write `audit_logs`.
 */
export const EMBEDDED_SIGNUP_AUDIT_ACTION =
	"whatsapp.embedded_signup_completed";

/** `audit_logs.metadata.source` of every Embedded Signup marker row. */
export const EMBEDDED_SIGNUP_MARKER_SOURCE = "embedded_signup";

/**
 * Audit actions whose rows with `metadata.source = "embedded_signup"` prove a
 * number came through Embedded Signup: the exchange's own row and the
 * registration ledger rows it writes when it registers the number. Settings
 * reads them, and the retention sweep keeps them (only those rows).
 */
export const EMBEDDED_SIGNUP_MARKER_ACTIONS = [
	EMBEDDED_SIGNUP_AUDIT_ACTION,
	"phone_registration_attempt",
	"phone_registered",
] as const;

export interface OnboardingStatus {
	readonly complete: boolean;
	readonly completedCount: number;
	readonly totalCount: number;
	readonly nextStep?: string;
	readonly checklist: readonly SetupChecklistItem[];
	/** Absent on older payloads: treat as "manual". */
	readonly method?: OnboardingMethod;
	/**
	 * The method could not be read, so `method` fell back to "manual". An
	 * overview with this flag must not be cached.
	 */
	readonly methodLookupFailed?: boolean;
}

export interface SettingsOverview {
	readonly workspace: WorkspaceContext;
	readonly channel: ChannelSettingsSummary;
	readonly channels?: readonly ChannelSettingsSummary[];
	readonly providerAccounts?: readonly WhatsappProviderAccount[];
	readonly customerData: CustomerDataSettings;
	readonly billing: BillingSettings;
	readonly developer: DeveloperSettings;
	readonly onboarding: OnboardingStatus;
	readonly access: WorkspaceAccessSettings;
}

export interface WebhookDelivery {
	readonly id: string;
	readonly source: string;
	readonly direction: "inbound" | "outbound";
	readonly topic?: string;
	readonly deliveryId?: string;
	readonly dedupeKey?: string;
	readonly signatureValid: boolean;
	readonly processingStatus: WebhookProcessingStatus;
	readonly attemptCount: number;
	readonly lastError?: string;
	readonly receivedAt: string;
	readonly processedAt?: string;
	readonly payloadSummary: {
		readonly object: string;
		readonly entryCount: number;
	};
}

export interface OutboxJob {
	readonly id: string;
	readonly workspaceId: string;
	readonly jobType: string;
	readonly status: OutboxJobStatus;
	readonly priority: number;
	readonly createdAt: string;
	readonly scheduledAt: string;
	readonly startedAt?: string;
	readonly finishedAt?: string;
	readonly attemptCount: number;
	readonly maxAttempts: number;
	readonly dedupeKey?: string;
	readonly lastError?: string;
	readonly payloadSummary: string;
	readonly payload?: unknown;
}

export interface AuditLogEntry {
	readonly id: string;
	readonly actorType: "system" | "operator" | "integration";
	readonly action: string;
	readonly entityType: string;
	readonly entityId?: string;
	readonly createdAt: string;
	readonly summary: string;
}

export interface AccountAlert {
	readonly id: string;
	readonly workspaceId?: string;
	readonly severity: AccountAlertSeverity;
	readonly status: AccountAlertStatus;
	readonly type: string;
	readonly description: string;
	readonly createdAt: string;
}

export interface NoTrafficDiagnosticsSnapshot {
	readonly lookbackWindowHours: number;
	readonly latestWebhookReceivedAt?: string;
	readonly webhooksReceivedInLookbackWindow: number;
	readonly validSignaturesInLookbackWindow: number;
	readonly invalidSignaturesInLookbackWindow: number;
	readonly workspaceName: string;
	readonly workspaceSlug: string;
	readonly channelResolved: boolean;
	readonly channelId?: string;
	readonly channelDisplayName?: string;
	readonly channelPhoneNumberId?: string;
	readonly channelWabaId?: string;
	readonly channelIsActive: boolean;
}

export interface OperationsSnapshot {
	readonly webhookQueueDepth: number;
	readonly pendingOutboxJobs: number;
	readonly failedOutboxJobs: number;
	readonly unresolvedWebhookFailures: number;
	readonly auditEntriesLast24Hours: number;
	readonly noTrafficDiagnostics: NoTrafficDiagnosticsSnapshot;
}

export type ApiKeyScope = "management" | "data_read" | "data_write" | "webhook";

export interface ApiKey {
	readonly id: string;
	readonly workspaceId: string;
	readonly name: string;
	readonly keyPrefix: string;
	readonly scope: ApiKeyScope;
	readonly lastUsedAt?: string;
	readonly expiresAt?: string;
	readonly revokedAt?: string;
	readonly createdAt: string;
	readonly createdBy: string;
}

export interface ApiKeyCreateResult {
	readonly key: ApiKey;
	readonly fullKey: string;
}

export interface WebhookEntry {
	readonly id: string;
	readonly changes: Array<Record<string, unknown>>;
}

export interface WebhookEnvelope {
	readonly object: string;
	readonly entry: readonly WebhookEntry[];
}

export interface WebhookEvent {
	readonly id: string;
	readonly payload: WebhookEnvelope;
	readonly receivedAt: string;
}
