import type {
	ChannelProvider,
	Conversation,
	ConversationCampaignSummary,
	Message,
	MessageCtwaReferral,
	Operator,
	Tag,
	Template,
} from "@repo/domain";
import { GB_AGENT_CONNECTOR_ID } from "@repo/domain";
import { isServiceWindowOpen } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";
import { fetchClientContextsForConversationRows } from "./campaign-client-context";
import { resolveWorkspaceChannel } from "./channels";
import { fetchContactContextRowsByContactIds } from "./contact-context-rows";
import { fetchTravelContextsByContactIds } from "./contact-travel-context";
import { fetchContactsByIds } from "./contacts";
import {
	type ConversationReviewRequest,
	fetchActiveReviewRequestsByConversationIds,
} from "./conversation-review";
import {
	computeInboxSortKeyCursorAfterOverlay,
	InboxSortKeyUnavailableError,
	isInboxSortKeyEnabled,
	isInboxSortKeyFilteredEnabled,
	listInboxSortKeyPage,
	markInboxSortKeyUnavailable,
	readInboxSortAtForClient,
} from "./conversations-inbox-sort";
import {
	fetchHydrationTemplatesForWorkspace,
	isInboxParallelHydrateEnabled,
	isInboxPreviewEmbedEnabled,
	runIndependentLoads,
} from "./conversations-request-shape";
import { sanitizeFlowResponseForInbox } from "./flow-response-redaction";
import { fetchActiveConversationFlags } from "./inbox-flags";
import { toClientMediaUrl } from "./message-media-url";
import {
	MESSAGE_CTWA_REFERRAL_COLUMNS,
	MESSAGE_LIST_PREVIEW_COLUMNS,
	MESSAGE_THREAD_COLUMNS,
	type MessageCtwaReferralRow,
	type MessageListPreviewRow,
	type MessageThreadRow,
	messageReadClient,
} from "./message-projections";
import {
	fetchReplyTriageByConversation,
	toConversationReplyTriage,
} from "./reply-triage";
import { countRows, expectData, extractPayloadRecord } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── CONVERSATIONS domain ───

const normalizeChannelProvider = (value: unknown): ChannelProvider =>
	value === "website_widget" ? "website_widget" : "meta_whatsapp_cloud";

type ConversationChannelSummaryRow = {
	readonly id: string;
	readonly provider: ChannelProvider;
	readonly display_name?: string | null;
};

type PendingGbAgentDraftRow = {
	readonly id: string;
	readonly conversation_id: string;
	readonly route?: string | null;
	readonly proposed_at: string;
	readonly metadata?: Record<string, unknown> | null;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isGbAgentConnectorDraftMetadata = (
	metadata: Record<string, unknown> | null | undefined,
): boolean => {
	if (!metadata) return false;
	const connector = isPlainRecord(metadata.connector)
		? metadata.connector
		: null;
	if (connector?.id === GB_AGENT_CONNECTOR_ID) return true;
	const connectorResponse = isPlainRecord(metadata.connectorResponse)
		? metadata.connectorResponse
		: null;
	return connectorResponse?.connectorId === GB_AGENT_CONNECTOR_ID;
};

const mapPendingGbAgentDraftSummary = (
	row: PendingGbAgentDraftRow,
): Conversation["gbAgentDraft"] | null => {
	const metadata = isPlainRecord(row.metadata) ? row.metadata : null;
	if (!isGbAgentConnectorDraftMetadata(metadata)) return null;
	const metadataStatus =
		typeof metadata?.status === "string" ? metadata.status : null;
	const status =
		row.route === "human_review" || metadataStatus === "human_review"
			? "human_review"
			: row.route === "draft_reply"
				? "ready"
				: null;
	if (!status) return null;
	return { id: row.id, status, proposedAt: row.proposed_at };
};

const fetchPendingGbAgentDraftsByConversationIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, NonNullable<Conversation["gbAgentDraft"]>>> => {
	const uniqueConversationIds = [...new Set(conversationIds.filter(Boolean))];
	const candidateSummaries = new Map<
		string,
		NonNullable<Conversation["gbAgentDraft"]>
	>();
	if (uniqueConversationIds.length === 0) return candidateSummaries;

	// message_drafts generated types can lag connector metadata columns. This is
	// a list-level, non-PII summary only: id/status/proposedAt for an operator
	// visibility badge, never draft content or connector evidence. Batch the .in()
	// filter to avoid oversized PostgREST URLs on 500-row inbox pages.
	const BATCH_SIZE = 100;
	for (let i = 0; i < uniqueConversationIds.length; i += BATCH_SIZE) {
		const batch = uniqueConversationIds.slice(i, i + BATCH_SIZE);
		// biome-ignore lint/suspicious/noExplicitAny: connector metadata shape is JSONB.
		const result = await (admin as any)
			.from("message_drafts")
			.select("id, conversation_id, route, proposed_at, metadata")
			.eq("workspace_id", workspaceId)
			.eq("status", "pending")
			.in("conversation_id", batch)
			.order("proposed_at", { ascending: false })
			.limit(1000);

		if (result.error || !Array.isArray(result.data)) continue;
		for (const row of result.data as PendingGbAgentDraftRow[]) {
			if (candidateSummaries.has(row.conversation_id)) continue;
			const summary = mapPendingGbAgentDraftSummary(row);
			if (summary) candidateSummaries.set(row.conversation_id, summary);
		}
	}

	const proposedAtValues = [...candidateSummaries.values()].map(
		(summary) => summary.proposedAt,
	);
	if (proposedAtValues.length === 0) return candidateSummaries;
	const earliestCandidateProposedAt = proposedAtValues.reduce((min, value) =>
		value < min ? value : min,
	);
	const latestHumanOutboundByConversation = new Map<string, string>();
	const candidateConversationIds = [...candidateSummaries.keys()];
	for (let i = 0; i < candidateConversationIds.length; i += BATCH_SIZE) {
		const batch = candidateConversationIds.slice(i, i + BATCH_SIZE);
		// A real operator/manual outbound means the human already intervened after
		// the GB-Agent handoff. Keep automated journey acknowledgements (created_by
		// NULL) from clearing the flag.
		// biome-ignore lint/suspicious/noExplicitAny: created_by is generated-type lagged in some environments.
		const result = await (admin as any)
			.from("messages")
			.select("conversation_id, created_at")
			.eq("workspace_id", workspaceId)
			.eq("direction", "outbound")
			.not("created_by", "is", null)
			.in("conversation_id", batch)
			.gte("created_at", earliestCandidateProposedAt)
			.order("created_at", { ascending: false })
			.limit(1000);
		if (result.error || !Array.isArray(result.data)) continue;
		for (const row of result.data as Array<{
			readonly conversation_id?: string | null;
			readonly created_at?: string | null;
		}>) {
			if (!row.conversation_id || !row.created_at) continue;
			if (!latestHumanOutboundByConversation.has(row.conversation_id)) {
				latestHumanOutboundByConversation.set(
					row.conversation_id,
					row.created_at,
				);
			}
		}
	}

	const summaries = new Map<
		string,
		NonNullable<Conversation["gbAgentDraft"]>
	>();
	for (const [conversationId, summary] of candidateSummaries) {
		const latestHumanOutbound =
			latestHumanOutboundByConversation.get(conversationId);
		if (latestHumanOutbound && latestHumanOutbound >= summary.proposedAt)
			continue;
		summaries.set(conversationId, summary);
	}
	return summaries;
};

const mapConversationChannelSummary = (
	channel: ConversationChannelSummaryRow | null | undefined,
	channelId: string,
): Conversation["channel"] => ({
	id: channel?.id ?? channelId,
	provider: normalizeChannelProvider(channel?.provider),
	...(channel?.display_name ? { displayName: channel.display_name } : {}),
});

const fetchConversationChannelsByIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	channelIds: readonly string[],
): Promise<Map<string, ConversationChannelSummaryRow>> => {
	const uniqueIds = [...new Set(channelIds.filter(Boolean))];
	const channels = new Map<string, ConversationChannelSummaryRow>();
	if (uniqueIds.length === 0) return channels;
	const result = await admin
		.from("channels")
		.select("id, provider, display_name")
		.eq("workspace_id", workspaceId)
		.in("id", uniqueIds);
	if (result.error) {
		throw new Error(`fetch conversation channels: ${result.error.message}`);
	}
	for (const row of (result.data ?? []) as Array<Record<string, unknown>>) {
		const id = String(row.id);
		channels.set(id, {
			id,
			provider: normalizeChannelProvider(row.provider),
			display_name:
				typeof row.display_name === "string" ? row.display_name : null,
		});
	}
	return channels;
};

export type MessageDeltaCursor = {
	readonly createdAt: string;
	readonly id: string;
};

export type MessageUpdatedAtCursor = {
	readonly updatedAt: string;
	readonly id: string;
};

export type ConversationMessagesPage = {
	readonly messages: Message[];
	readonly pageInfo: {
		// Latest-window and `before` pages: older messages exist past this page.
		readonly hasMoreBefore: boolean;
		// `after` and `updatedAfter` pages: more rows past this page's last row.
		// The inbox cache keeps reading (or reloads the latest window) instead of
		// stopping at one page and leaving a hole in the thread.
		readonly hasMoreAfter: boolean;
		readonly latestWatermark: MessageDeltaCursor | null;
		readonly latestUpdatedWatermark: MessageUpdatedAtCursor | null;
	};
};

export type ListConversationMessagesInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly limit?: number;
	readonly after?: MessageDeltaCursor;
	readonly before?: MessageDeltaCursor;
	// BORD-513 prerequisite: lets the inbox cache pick up status mutations
	// (sent → delivered → read → failed) on rows it has already cached.
	// When set, the response includes rows where updated_at > value.updatedAt
	// OR (updated_at = value.updatedAt AND id > value.id), regardless of
	// created_at. Mutually exclusive with before/after at the route layer.
	readonly updatedAfter?: MessageUpdatedAtCursor;
};

type FlowEventResponse = {
	readonly response: Record<string, unknown>;
	readonly isLegacyPayloadFallback: boolean;
};
type FlowEventResponseByMessageId = Map<string, FlowEventResponse>;

export const mapMessageDirection = (
	direction: Row<"messages">["direction"],
): Message["direction"] => (direction === "system" ? "internal" : direction);

export const mapConversationStatus = (
	row: Row<"conversations">,
	provider: ChannelProvider = "meta_whatsapp_cloud",
): Conversation["status"] => {
	if (row.status === "resolved" || row.status === "archived") {
		return "resolved";
	}

	if (
		provider === "meta_whatsapp_cloud" &&
		!isServiceWindowOpen(row.service_window_state, row.service_window_closes_at)
	) {
		return "needs_template";
	}

	if (row.status === "waiting") {
		return "pending";
	}

	return "open";
};

export const resolveServiceWindowClosesAt = (
	row: Row<"conversations">,
): string => {
	if (row.service_window_closes_at) {
		return row.service_window_closes_at;
	}

	return new Date(
		Date.parse(row.last_message_at) + 24 * 60 * 60 * 1000,
	).toISOString();
};

// v0.18.205: the inbox sort key, only when INBOX_SORT_KEY=inbox_sort_at is
// on and the column exists. Omitted otherwise, so the client keeps ordering
// by lastMessageAt exactly as before.
const withInboxSortAt = (
	row: Row<"conversations">,
): { readonly inboxSortAt?: string | null } => {
	const inboxSortAt = readInboxSortAtForClient(row);
	return inboxSortAt === undefined ? {} : { inboxSortAt };
};

// BORD-349: pin / mute / close columns exposed to the domain layer.
// The DB migration (pinned_at, muted_until, closed_at on conversations)
// may lag generated types, so we read them via a loose cast (repo convention).
// Temporary generated-type-lag shim for archive columns until `archived_at` is
// present in Row<"conversations"> and the Supabase query builder type.
type ConversationArchiveQuery = ReturnType<SupabaseClient<Database>["from"]> & {
	readonly not: (
		column: "archived_at",
		operator: "is",
		value: null,
	) => ConversationArchiveQuery;
	readonly is: (column: "archived_at", value: null) => ConversationArchiveQuery;
};

const asConversationArchiveQuery = (
	query: ReturnType<SupabaseClient<Database>["from"]>,
): ConversationArchiveQuery => query as unknown as ConversationArchiveQuery;

const groupMetadataRecord = (
	row: Row<"conversations">,
): Record<string, unknown> => extractPayloadRecord(row.metadata) ?? {};

export const isGroupConversationRow = (row: Row<"conversations">): boolean => {
	const loose = row as unknown as {
		is_group?: boolean;
		conversation_type?: string;
		chat_type?: string;
	};
	const metadata = groupMetadataRecord(row);
	const type =
		loose.conversation_type ??
		loose.chat_type ??
		metadata.conversationType ??
		metadata.chatType ??
		metadata.type;
	return (
		loose.is_group === true || metadata.isGroup === true || type === "group"
	);
};

const numberOrUndefined = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const stringOrUndefined = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim().length > 0
		? value.trim()
		: undefined;

const normalizeTemplateComponentType = (value: unknown) =>
	typeof value === "string" ? value.trim().toLowerCase() : "";

const extractTemplateHeaderImageMediaId = (
	payload: Record<string, unknown> | null,
): string | undefined => {
	const directMediaId =
		stringOrUndefined(payload?.imageMediaId) ??
		stringOrUndefined(payload?.metaMediaId) ??
		stringOrUndefined(payload?.templateHeaderMediaId);
	if (directMediaId) return directMediaId;
	if (!Array.isArray(payload?.templateComponents)) return undefined;
	for (const component of payload.templateComponents) {
		if (!isPlainRecord(component)) continue;
		if (normalizeTemplateComponentType(component.type) !== "header") continue;
		const parameters = Array.isArray(component.parameters)
			? component.parameters
			: [];
		for (const parameter of parameters) {
			if (!isPlainRecord(parameter)) continue;
			if (normalizeTemplateComponentType(parameter.type) !== "image") continue;
			const image = isPlainRecord(parameter.image) ? parameter.image : null;
			const id = stringOrUndefined(image?.id);
			if (id) return id;
		}
	}
	return undefined;
};

const extractTemplateButtonsFromComponents = (
	components: readonly Record<string, unknown>[] | undefined,
): NonNullable<Message["meta"]>["templateButtons"] | undefined => {
	if (!components) return undefined;
	const buttons: { type?: string; text: string }[] = [];
	for (const component of components) {
		if (normalizeTemplateComponentType(component.type) !== "buttons") continue;
		const rawButtons = Array.isArray(component.buttons)
			? component.buttons
			: [];
		for (const button of rawButtons) {
			if (!isPlainRecord(button)) continue;
			const text = stringOrUndefined(button.text);
			if (!text) continue;
			const type = stringOrUndefined(button.type);
			buttons.push({
				text,
				...(type ? { type } : {}),
			});
		}
	}
	return buttons.length > 0 ? buttons : undefined;
};

const findTemplateForMessage = (
	row: MessageListPreviewRow,
	payload: Record<string, unknown> | null,
	templates?: readonly Pick<Template, "components" | "locale" | "name">[],
): Pick<Template, "components" | "locale" | "name"> | undefined => {
	if (!row.template_name || !templates || templates.length === 0)
		return undefined;
	const locale =
		stringOrUndefined(payload?.templateLocale) ??
		stringOrUndefined(payload?.template_locale);
	const matchingName = templates.filter(
		(template) => template.name === row.template_name,
	);
	return (
		(locale
			? matchingName.find((template) => template.locale === locale)
			: undefined) ?? matchingName[0]
	);
};

export const mapGroupConversationSummary = (
	row: Row<"conversations">,
): Conversation["group"] => {
	if (!isGroupConversationRow(row)) return null;
	const metadata = groupMetadataRecord(row);
	return {
		id: stringOrUndefined(
			metadata.groupId ?? metadata.group_id ?? metadata.waGroupId,
		),
		name: stringOrUndefined(
			metadata.groupName ?? metadata.group_name ?? row.subject,
		),
		participantCount: numberOrUndefined(
			metadata.participantCount ?? metadata.participant_count,
		),
		inviteLink: stringOrUndefined(metadata.inviteLink ?? metadata.invite_link),
	};
};

const normalizeCtwaReferralForConversation = (
	payload: Record<string, unknown> | null,
): Record<string, unknown> | null => {
	if (payload?.ctwaReferral && typeof payload.ctwaReferral === "object") {
		return payload.ctwaReferral as Record<string, unknown>;
	}
	if (payload?.referral && typeof payload.referral === "object") {
		const raw = payload.referral as Record<string, unknown>;
		return {
			sourceType:
				typeof raw.source_type === "string" ? raw.source_type : undefined,
			sourceId: typeof raw.source_id === "string" ? raw.source_id : undefined,
			ctwaClid: typeof raw.ctwa_clid === "string" ? raw.ctwa_clid : undefined,
			sourceUrl:
				typeof raw.source_url === "string" ? raw.source_url : undefined,
			headline: typeof raw.headline === "string" ? raw.headline : undefined,
			mediaType:
				typeof raw.media_type === "string" ? raw.media_type : undefined,
		};
	}
	return null;
};

/** @internal Exported for unit tests; extracts CTWA attribution from inbound-only message rows. */
export const readCtwaAttributionFromMessages = (
	rows: readonly MessageCtwaReferralRow[] | undefined,
): Conversation["attribution"] => {
	// BORD-405 v0.15.66 hardening: enforce inbound-only inside the predicate
	// so the list path (which pre-filters to inbound) and the single-conversation
	// hydrator (which receives the full thread) cannot diverge. CTWA referrals
	// only ever ride on inbound messages — an outbound row that ever started
	// carrying a referral-shaped field (echo metadata, future templating)
	// would otherwise be picked up here and mis-attribute the conversation.
	const referralRow = rows?.find(
		(row) =>
			row.direction === "inbound" &&
			normalizeCtwaReferralForConversation(extractPayloadRecord(row.payload)),
	);
	if (!referralRow) return null;
	const referral = normalizeCtwaReferralForConversation(
		extractPayloadRecord(referralRow.payload),
	);
	if (!referral) return null;
	return {
		provider: "meta_whatsapp_cloud",
		sourceType:
			typeof referral.sourceType === "string" ? referral.sourceType : undefined,
		sourceId:
			typeof referral.sourceId === "string" ? referral.sourceId : undefined,
		ctwaClid:
			typeof referral.ctwaClid === "string" ? referral.ctwaClid : undefined,
		sourceUrl:
			typeof referral.sourceUrl === "string" ? referral.sourceUrl : undefined,
		headline:
			typeof referral.headline === "string" ? referral.headline : undefined,
		mediaType:
			typeof referral.mediaType === "string" ? referral.mediaType : undefined,
		firstSeenAt:
			typeof referral.firstSeenAt === "string"
				? referral.firstSeenAt
				: referralRow.created_at,
	};
};

/**
 * BORD-405: Columns we project from `conversation_attributions` whenever we
 * hydrate a Conversation summary. Defined once here so the listConversations
 * path and the single-conversation hydrator can never drift — drift is
 * exactly what caused the orange card to disappear after mark-read in v0.15.62.
 */
const ATTRIBUTION_ENRICHMENT_COLUMNS =
	"conversation_id, source_type, source_id, ctwa_clid, source_url, headline, media_type, ad_body_preview, image_url, welcome_message_text, enrichment_status, enrichment_attempted_at, enrichment_error, meta_ad_id, meta_ad_name, meta_adset_id, meta_adset_name, meta_campaign_id, meta_campaign_name, creative_id, creative_name, utm_source, utm_medium, utm_campaign, utm_content, utm_term, fbclid, first_seen_at" as const;

interface AttributionEnrichmentRow {
	readonly conversation_id: string;
	readonly source_type: "ad" | "post" | "referral_conversion" | string | null;
	readonly source_id: string | null;
	readonly ctwa_clid: string | null;
	readonly source_url: string | null;
	readonly headline: string | null;
	readonly media_type: string | null;
	readonly ad_body_preview: string | null;
	readonly image_url: string | null;
	readonly welcome_message_text: string | null;
	readonly enrichment_status:
		| "pending"
		| "enriched"
		| "failed"
		| "unavailable"
		| null;
	readonly enrichment_attempted_at: string | null;
	readonly enrichment_error: string | null;
	readonly meta_ad_id: string | null;
	readonly meta_ad_name: string | null;
	readonly meta_adset_id: string | null;
	readonly meta_adset_name: string | null;
	readonly meta_campaign_id: string | null;
	readonly meta_campaign_name: string | null;
	readonly creative_id: string | null;
	readonly creative_name: string | null;
	readonly utm_source: string | null;
	readonly utm_medium: string | null;
	readonly utm_campaign: string | null;
	readonly utm_content: string | null;
	readonly utm_term: string | null;
	readonly fbclid: string | null;
	readonly first_seen_at: string | null;
}

const mergeEnrichedAttribution = (
	base: NonNullable<Conversation["attribution"]> | null | undefined,
	enriched: AttributionEnrichmentRow | undefined,
): Conversation["attribution"] => {
	if (!base && !enriched) return null;
	const baseSafe: NonNullable<Conversation["attribution"]> = base ?? {
		provider: "meta_whatsapp_cloud",
	};
	if (!enriched) return baseSafe;
	return {
		...baseSafe,
		sourceType: baseSafe.sourceType ?? enriched.source_type ?? undefined,
		sourceId: baseSafe.sourceId ?? enriched.source_id ?? undefined,
		ctwaClid: baseSafe.ctwaClid ?? enriched.ctwa_clid,
		sourceUrl: baseSafe.sourceUrl ?? enriched.source_url ?? undefined,
		headline: baseSafe.headline ?? enriched.headline ?? undefined,
		mediaType: baseSafe.mediaType ?? enriched.media_type ?? undefined,
		firstSeenAt: baseSafe.firstSeenAt ?? enriched.first_seen_at ?? undefined,
		adBodyPreview: enriched.ad_body_preview,
		imageUrl: enriched.image_url,
		welcomeMessageText: enriched.welcome_message_text,
		enrichmentStatus: enriched.enrichment_status ?? undefined,
		enrichmentAttemptedAt: enriched.enrichment_attempted_at,
		enrichmentError: enriched.enrichment_error,
		metaAdId: enriched.meta_ad_id,
		metaAdName: enriched.meta_ad_name,
		metaAdsetId: enriched.meta_adset_id,
		metaAdsetName: enriched.meta_adset_name,
		metaCampaignId: enriched.meta_campaign_id,
		metaCampaignName: enriched.meta_campaign_name,
		creativeId: enriched.creative_id,
		creativeName: enriched.creative_name,
		utmSource: enriched.utm_source,
		utmMedium: enriched.utm_medium,
		utmCampaign: enriched.utm_campaign,
		utmContent: enriched.utm_content,
		utmTerm: enriched.utm_term,
		fbclid: enriched.fbclid,
	};
};

export const readConversationActionColumns = (
	row: Row<"conversations">,
): {
	readonly pinnedAt: string | null;
	readonly mutedUntil: string | null;
	readonly robotPausedUntil: string | null;
	readonly closedAt: string | null;
	readonly archivedAt: string | null;
	readonly campaignId: string | null;
} => {
	const loose = row as unknown as {
		pinned_at?: string | null;
		muted_until?: string | null;
		robot_paused_until?: string | null;
		closed_at?: string | null;
		archived_at?: string | null;
		campaign_id?: string | null;
	};
	return {
		pinnedAt: loose.pinned_at ?? null,
		mutedUntil: loose.muted_until ?? null,
		robotPausedUntil: loose.robot_paused_until ?? null,
		closedAt: loose.closed_at ?? null,
		archivedAt: loose.archived_at ?? null,
		campaignId: loose.campaign_id ?? null,
	};
};

const isOperatorRole = (role: unknown): role is Operator["role"] =>
	role === "admin" ||
	role === "manager" ||
	role === "agent" ||
	role === "analyst";

const createFallbackOperator = (userId: string): Operator => ({
	id: userId,
	name: `User ${userId.slice(0, 8)}`,
	email: userId,
	avatar: undefined,
	role: "agent",
});

const fetchAssigneesForConversationRows = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationRows: readonly Row<"conversations">[],
): Promise<Map<string, Operator[]>> => {
	const conversationIds = conversationRows.map(
		(conversation) => conversation.id,
	);
	if (conversationIds.length === 0) {
		return new Map();
	}

	const legacyAssigneeIds = conversationRows
		.map((conversation) => conversation.assignee_user_id)
		.filter((id): id is string => typeof id === "string");
	const assignmentsByConversation = new Map<string, string[]>();
	const additiveAssigneeIds: string[] = [];

	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees is pending generated types
	const assignmentResult = await (admin as any)
		.from("conversation_assignees")
		.select("conversation_id, user_id")
		.eq("workspace_id", workspaceId)
		.in("conversation_id", conversationIds);
	if (!assignmentResult.error && assignmentResult.data) {
		for (const row of assignmentResult.data as Array<{
			conversation_id: string;
			user_id: string;
		}>) {
			assignmentsByConversation.set(row.conversation_id, [
				...(assignmentsByConversation.get(row.conversation_id) ?? []),
				row.user_id,
			]);
			additiveAssigneeIds.push(row.user_id);
		}
	}

	const assigneeUserIds = [
		...new Set([...legacyAssigneeIds, ...additiveAssigneeIds]),
	];
	const assigneeMap = new Map<string, Operator>();
	if (assigneeUserIds.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: profile columns are pending generated types
		const memberResult = await (admin as any)
			.from("workspace_members")
			.select("user_id, role, first_name, last_name, avatar_url")
			.eq("workspace_id", workspaceId)
			.in("user_id", assigneeUserIds);
		if (!memberResult.error && memberResult.data) {
			for (const member of memberResult.data as Array<
				Record<string, unknown>
			>) {
				const userId = String(member.user_id);
				const firstName =
					typeof member.first_name === "string" ? member.first_name.trim() : "";
				const lastName =
					typeof member.last_name === "string" ? member.last_name.trim() : "";
				const displayName =
					[firstName, lastName].filter(Boolean).join(" ") ||
					`User ${userId.slice(0, 8)}`;
				assigneeMap.set(userId, {
					id: userId,
					name: displayName,
					email: userId,
					avatar:
						typeof member.avatar_url === "string"
							? member.avatar_url
							: undefined,
					role: isOperatorRole(member.role) ? member.role : "agent",
				});
			}
		}
	}

	const assigneesByConversation = new Map<string, Operator[]>();
	for (const conversation of conversationRows) {
		const assignedUserIds =
			assignmentsByConversation.get(conversation.id) ??
			(conversation.assignee_user_id ? [conversation.assignee_user_id] : []);
		assigneesByConversation.set(
			conversation.id,
			assignedUserIds.map(
				(userId) => assigneeMap.get(userId) ?? createFallbackOperator(userId),
			),
		);
	}

	return assigneesByConversation;
};

export const mapMessageRow = (
	row: MessageListPreviewRow,
	flowEventResponses?: FlowEventResponseByMessageId,
	templates?: readonly Pick<Template, "components" | "locale" | "name">[],
): Message => {
	const payload = extractPayloadRecord(row.payload);
	const sendMode =
		row.send_mode === "freeform" ||
		row.send_mode === "template" ||
		row.send_mode === "interactive" ||
		row.send_mode === "media"
			? row.send_mode
			: undefined;
	const isOutboundTemplate =
		row.direction === "outbound" && sendMode === "template";
	const templateHeaderMediaId = isOutboundTemplate
		? extractTemplateHeaderImageMediaId(payload)
		: undefined;
	const template = isOutboundTemplate
		? findTemplateForMessage(row, payload, templates)
		: undefined;
	const templateButtons = isOutboundTemplate
		? extractTemplateButtonsFromComponents(template?.components)
		: undefined;

	// BORD-342: media_* columns not yet in generated types; read through any.
	// biome-ignore lint/suspicious/noExplicitAny: media_* columns pending generated-types refresh
	const rawRow = row as any;
	const mediaTypeRaw = rawRow.media_type as string | null | undefined;
	const isSupportedMediaType = (
		value: unknown,
	): value is NonNullable<Message["media"]>["type"] =>
		value === "image" ||
		value === "video" ||
		value === "audio" ||
		value === "document" ||
		value === "sticker";
	let media: Message["media"] = isSupportedMediaType(mediaTypeRaw)
		? {
				type: mediaTypeRaw,
				url:
					typeof rawRow.media_url === "string" ? rawRow.media_url : undefined,
				s3Key:
					typeof rawRow.media_s3_key === "string"
						? rawRow.media_s3_key
						: undefined,
				mimeType:
					typeof rawRow.media_mime_type === "string"
						? rawRow.media_mime_type
						: undefined,
				sha256:
					typeof rawRow.media_sha256 === "string"
						? rawRow.media_sha256
						: undefined,
				caption:
					typeof rawRow.media_caption === "string"
						? rawRow.media_caption
						: undefined,
				filename:
					typeof rawRow.media_filename === "string"
						? rawRow.media_filename
						: undefined,
				sizeBytes:
					typeof rawRow.media_size_bytes === "number"
						? rawRow.media_size_bytes
						: undefined,
			}
		: undefined;

	// BORD-402: Defensive fallback — if media is still undefined but the raw
	// payload carries outbound media/template image data or a recognised inbound
	// messageType, derive the media object from the JSONB payload. This covers
	// outbound rows whose media_* columns are not populated plus older inbound
	// rows not yet backfilled.
	if (media === undefined && payload !== null && typeof payload === "object") {
		const p = payload as Record<string, unknown>;
		const payloadMediaType = p.mediaType;
		if (
			isSupportedMediaType(payloadMediaType) &&
			typeof p.mediaUrl === "string"
		) {
			media = {
				type: payloadMediaType,
				url: p.mediaUrl,
				s3Key: undefined,
				mimeType: undefined,
				sha256: undefined,
				caption:
					typeof p.mediaCaption === "string" ? p.mediaCaption : undefined,
				filename:
					typeof p.mediaFilename === "string" ? p.mediaFilename : undefined,
				sizeBytes: undefined,
			};
		}
		if (media === undefined && isOutboundTemplate) {
			const headerImageUrl =
				typeof p.headerImageUrl === "string"
					? p.headerImageUrl
					: typeof p.header_image_url === "string"
						? p.header_image_url
						: undefined;
			if (headerImageUrl?.trim()) {
				media = {
					type: "image",
					url: headerImageUrl,
					s3Key: undefined,
					mimeType: undefined,
					sha256: undefined,
					caption: undefined,
					filename: undefined,
					sizeBytes: undefined,
				};
			}
		}
		if (media === undefined && Array.isArray(p.templateComponents)) {
			for (const component of p.templateComponents) {
				if (
					!component ||
					typeof component !== "object" ||
					Array.isArray(component)
				) {
					continue;
				}
				const componentRecord = component as Record<string, unknown>;
				if (componentRecord.type !== "header") continue;
				const parameters = Array.isArray(componentRecord.parameters)
					? componentRecord.parameters
					: [];
				for (const parameter of parameters) {
					if (
						!parameter ||
						typeof parameter !== "object" ||
						Array.isArray(parameter)
					) {
						continue;
					}
					const parameterRecord = parameter as Record<string, unknown>;
					const image = parameterRecord.image;
					if (
						parameterRecord.type !== "image" ||
						!image ||
						typeof image !== "object" ||
						Array.isArray(image)
					) {
						continue;
					}
					const link = (image as Record<string, unknown>).link;
					if (typeof link !== "string" || link.trim().length === 0) {
						continue;
					}
					media = {
						type: "image",
						url: link,
						s3Key: undefined,
						mimeType: undefined,
						sha256: undefined,
						caption: undefined,
						filename: undefined,
						sizeBytes: undefined,
					};
					break;
				}
				if (media) break;
			}
		}
	}

	if (media === undefined && isOutboundTemplate && templateHeaderMediaId) {
		media = {
			type: "image",
			url: `/api/inbox/messages/${row.id}/template-header-image`,
			s3Key: undefined,
			mimeType: undefined,
			sha256: undefined,
			caption: undefined,
			filename: undefined,
			sizeBytes: undefined,
		};
	}

	if (media === undefined && payload !== null && typeof payload === "object") {
		const payloadMessageType = (payload as Record<string, unknown>).messageType;
		if (isSupportedMediaType(payloadMessageType)) {
			const p = payload as Record<string, unknown>;
			const mediaObj =
				typeof p[payloadMessageType] === "object" &&
				p[payloadMessageType] !== null &&
				!Array.isArray(p[payloadMessageType])
					? (p[payloadMessageType] as Record<string, unknown>)
					: null;
			const caption =
				typeof mediaObj?.caption === "string" ? mediaObj.caption : undefined;
			const filename =
				typeof mediaObj?.filename === "string"
					? mediaObj.filename
					: typeof mediaObj?.fileName === "string"
						? mediaObj.fileName
						: undefined;
			const mimeType =
				typeof mediaObj?.mime_type === "string"
					? mediaObj.mime_type
					: typeof mediaObj?.mimeType === "string"
						? mediaObj.mimeType
						: undefined;
			const sha256 =
				typeof mediaObj?.sha256 === "string" ? mediaObj.sha256 : undefined;
			media = {
				type: payloadMessageType,
				url: undefined,
				s3Key: undefined,
				mimeType,
				sha256,
				caption,
				filename,
				sizeBytes: undefined,
			};
		}
	}

	// BORD-1109: with STORAGE_PRIVATE_MEDIA=true, stored storage references
	// (media_s3_key, current or retired MinIO URLs) become the authenticated
	// /api/media route. Flag off: identity, env is not even parsed. The
	// realtime inbound broadcast uses the same mapping (toClientMediaUrl).
	if (media) {
		const displayUrl = toClientMediaUrl(media.url, media.s3Key);
		if (displayUrl !== media.url) media = { ...media, url: displayUrl };
	}

	const flowResponseEvent = flowEventResponses?.get(row.id);
	const flowResponseRedacted =
		sanitizeFlowResponseForInbox(payload?.flowResponseRedacted) ??
		flowResponseEvent?.response;
	const replyKind =
		typeof payload?.replyKind === "string"
			? payload.replyKind
			: flowResponseEvent?.isLegacyPayloadFallback
				? "interactive_flow"
				: undefined;
	const interactiveReplyId =
		stringOrUndefined(payload?.buttonId) ??
		stringOrUndefined(payload?.interactiveReplyId);
	const interactiveReplyTitle =
		stringOrUndefined(payload?.buttonTitle) ??
		stringOrUndefined(payload?.interactiveReplyTitle);
	const interactiveReplyDescription =
		stringOrUndefined(payload?.buttonDescription) ??
		stringOrUndefined(payload?.interactiveReplyDescription);
	const deletedAt =
		typeof payload?.deletedAt === "string" ? payload.deletedAt : undefined;
	const deletedBy =
		typeof payload?.deletedBy === "string" ? payload.deletedBy : undefined;
	// Reaction target + emoji. Outbound operator reactions persist these as flat
	// `payload.reactionTargetProviderMessageId`/`reactionEmoji`; inbound customer
	// reactions persist a nested `payload.reaction = { targetProviderMessageId,
	// emoji, removed }`. Read both shapes so the render layer can fold either
	// into a badge on the target message. (Note: `emoji === ""` means removed.)
	const nestedReaction =
		payload?.reaction && typeof payload.reaction === "object"
			? (payload.reaction as Record<string, unknown>)
			: undefined;
	const reactionTargetProviderMessageId =
		typeof payload?.reactionTargetProviderMessageId === "string"
			? payload.reactionTargetProviderMessageId
			: typeof nestedReaction?.targetProviderMessageId === "string"
				? nestedReaction.targetProviderMessageId
				: undefined;
	const reactionEmoji =
		typeof payload?.reactionEmoji === "string"
			? payload.reactionEmoji
			: typeof nestedReaction?.emoji === "string"
				? nestedReaction.emoji
				: undefined;
	// Threaded reply: provider message id this message quotes. Surfaced for
	// both directions (inbound customer replies and outbound operator replies).
	const quotedProviderMessageId =
		typeof payload?.quotedProviderMessageId === "string"
			? payload.quotedProviderMessageId
			: undefined;
	const sourceDraftId =
		typeof payload?.sourceDraftId === "string"
			? payload.sourceDraftId
			: undefined;
	const aiGenerated =
		row.direction === "outbound" &&
		(Boolean(sourceDraftId) || row.author_label === "GB Agent");

	// Per-message CTWA referral (BORD: inline return-ad boxes). Referrals only
	// ride inbound messages; guard on direction so an outbound echo could never
	// surface a phantom ad box. Maps the persisted `payload.ctwaReferral` shape
	// onto the typed `Message.meta.ctwaReferral`.
	const ctwaReferralRecord =
		row.direction === "inbound" &&
		payload?.ctwaReferral &&
		typeof payload.ctwaReferral === "object"
			? (payload.ctwaReferral as Record<string, unknown>)
			: null;
	const ctwaReferralFields = ctwaReferralRecord
		? {
				sourceType: stringOrUndefined(ctwaReferralRecord.sourceType),
				sourceId: stringOrUndefined(ctwaReferralRecord.sourceId),
				sourceUrl: stringOrUndefined(ctwaReferralRecord.sourceUrl),
				headline: stringOrUndefined(ctwaReferralRecord.headline),
				body: stringOrUndefined(ctwaReferralRecord.body),
				mediaType: stringOrUndefined(ctwaReferralRecord.mediaType),
				imageUrl: stringOrUndefined(ctwaReferralRecord.imageUrl),
				welcomeMessageText: stringOrUndefined(
					ctwaReferralRecord.welcomeMessageText,
				),
			}
		: null;
	// Only surface a referral with substantive content — an empty `{}` payload
	// must not occupy the origin slot (and trigger a blank inline box).
	const ctwaReferral: MessageCtwaReferral | undefined =
		ctwaReferralFields &&
		(ctwaReferralFields.sourceType ||
			ctwaReferralFields.sourceId ||
			ctwaReferralFields.sourceUrl ||
			ctwaReferralFields.headline ||
			ctwaReferralFields.body ||
			ctwaReferralFields.imageUrl)
			? {
					...ctwaReferralFields,
					firstSeenAt:
						stringOrUndefined(ctwaReferralRecord?.firstSeenAt) ??
						row.created_at,
				}
			: undefined;

	// BORD-414: unsupported-message error info persisted by the webhook
	// adapter (`payload.unsupported = { type, code, details }`). Surfaced on
	// `meta.unsupported` so the inbox renders a descriptive placeholder.
	const unsupportedRecord =
		payload?.unsupported && typeof payload.unsupported === "object"
			? (payload.unsupported as Record<string, unknown>)
			: null;
	const unsupportedInfo =
		unsupportedRecord || payload?.messageType === "unsupported"
			? {
					type:
						typeof unsupportedRecord?.type === "string"
							? unsupportedRecord.type
							: undefined,
					code:
						typeof unsupportedRecord?.code === "number"
							? unsupportedRecord.code
							: undefined,
					details:
						typeof unsupportedRecord?.details === "string"
							? unsupportedRecord.details
							: undefined,
				}
			: undefined;

	return {
		id: row.id,
		direction: mapMessageDirection(row.direction),
		deliveryStatus: row.status,
		sendMode,
		authorLabel: row.author_label,
		body: row.body,
		createdAt: row.created_at,
		providerMessageId: row.provider_message_id ?? undefined,
		templateName: row.template_name ?? undefined,
		meta: {
			errorCode: row.error_code ?? undefined,
			interactiveReplyId,
			interactiveReplyTitle,
			interactiveReplyDescription,
			templateHeaderMediaId,
			templateButtons,
			mediaType:
				typeof payload?.mediaType === "string" ? payload.mediaType : undefined,
			clientMessageId: row.client_message_id ?? undefined,
			client_message_id: row.client_message_id ?? undefined,
			sourceDraftId,
			aiGenerated,
			replyKind,
			flowResponseRedacted,
			flowResponseParseError:
				typeof payload?.flowResponseParseError === "string"
					? payload.flowResponseParseError
					: undefined,
			deletedAt,
			deletedBy,
			reactionTargetProviderMessageId,
			reactionEmoji,
			quotedProviderMessageId,
			ctwaReferral,
			unsupported: unsupportedInfo,
		},
		media,
	};
};

export type ConversationLabelRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly name: string;
	readonly color?: string | null;
	readonly created_at?: string | null;
};

export const createConversationTag = (
	conversationId: string,
	label: string,
	index: number,
): Tag => ({
	id: `${conversationId}:${index}:${label}`,
	label,
	tone: "neutral",
});

export const buildConversationTagsFromLabels = (
	conversationId: string,
	labels: readonly ConversationLabelRow[],
): Tag[] =>
	labels.map((label, index) => ({
		id: label.id || `${conversationId}:${index}:${label.name}`,
		label: label.name,
		tone: "neutral",
	}));

export type ConversationLabelFilter = {
	readonly labelIds?: readonly string[];
	readonly labelNames?: readonly string[];
};

const mapConversationReviewState = (
	review: ConversationReviewRequest | null | undefined,
): Conversation["review"] =>
	review
		? {
				id: review.id,
				assignedBy: review.assigned_by,
				assignedAt: review.assigned_at,
				closedBy: review.closed_by,
				closedAt: review.closed_at,
				noteId: review.note_id,
			}
		: null;

const uniqueNonEmpty = (values: readonly string[] | undefined): string[] =>
	Array.from(
		new Set((values ?? []).map((value) => value.trim()).filter(Boolean)),
	);

export const fetchConversationLabelsByConversationIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, ConversationLabelRow[]>> => {
	if (conversationIds.length === 0) return new Map();
	// biome-ignore lint/suspicious/noExplicitAny: conversation_label_links generated types may lag in deployments.
	const linksResult = await (admin as any)
		.from("conversation_label_links")
		.select("conversation_id, label_id")
		.in("conversation_id", [...conversationIds]);
	if (linksResult.error) {
		throw new Error(
			`load conversation label links: ${linksResult.error.message}`,
		);
	}

	const links = (linksResult.data ?? []) as Array<{
		conversation_id: string;
		label_id: string;
	}>;
	if (links.length === 0) return new Map();

	const labelIds = [...new Set(links.map((link) => link.label_id))];
	// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
	const labelsResult = await (admin as any)
		.from("conversation_labels")
		.select("id, workspace_id, name, color, created_at")
		.eq("workspace_id", workspaceId)
		.in("id", labelIds)
		.order("name", { ascending: true });
	if (labelsResult.error) {
		throw new Error(`load conversation labels: ${labelsResult.error.message}`);
	}

	const labelsById = new Map(
		((labelsResult.data ?? []) as ConversationLabelRow[]).map((label) => [
			label.id,
			label,
		]),
	);
	const byConversation = new Map<string, ConversationLabelRow[]>();
	for (const link of links) {
		const label = labelsById.get(link.label_id);
		if (!label) continue;
		byConversation.set(link.conversation_id, [
			...(byConversation.get(link.conversation_id) ?? []),
			label,
		]);
	}
	return byConversation;
};

export const filterConversationIdsByAssignees = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	assigneeIds: readonly string[] | undefined,
): Promise<string[]> => {
	const userIds = uniqueNonEmpty(assigneeIds);
	if (userIds.length === 0) return [];

	const conversationIdsByAssignee = new Set<string>();
	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees is pending generated types.
	const assignmentResult = await (admin as any)
		.from("conversation_assignees")
		.select("conversation_id, user_id")
		.eq("workspace_id", workspaceId)
		.in("user_id", userIds);
	if (assignmentResult.error) {
		throw new Error(
			`filter conversations by assignees: ${assignmentResult.error.message}`,
		);
	}
	for (const row of (assignmentResult.data ?? []) as Array<{
		conversation_id: string;
		user_id: string;
	}>) {
		conversationIdsByAssignee.add(row.conversation_id);
	}

	const legacyResult = await admin
		.from("conversations")
		.select("id, assignee_user_id")
		.eq("workspace_id", workspaceId)
		.in("assignee_user_id", userIds);
	if (legacyResult.error) {
		throw new Error(
			`filter legacy conversations by assignee: ${legacyResult.error.message}`,
		);
	}
	for (const row of legacyResult.data ?? []) {
		conversationIdsByAssignee.add(row.id);
	}

	return [...conversationIdsByAssignee];
};

const resolveConversationLabelIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	filter: ConversationLabelFilter,
): Promise<string[]> => {
	const directLabelIds = uniqueNonEmpty(filter.labelIds);
	const labelNames = uniqueNonEmpty(filter.labelNames);
	let labelIds: string[] = [];

	if (directLabelIds.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
		const directLabelResult = await (admin as any)
			.from("conversation_labels")
			.select("id")
			.eq("workspace_id", workspaceId)
			.in("id", directLabelIds);
		if (directLabelResult.error) {
			throw new Error(
				`resolve direct conversation label filters: ${directLabelResult.error.message}`,
			);
		}
		const resolvedDirectLabelIds = (
			(directLabelResult.data ?? []) as Array<{ id: string }>
		).map((row) => row.id);
		if (resolvedDirectLabelIds.length < directLabelIds.length) {
			return [];
		}
		labelIds = resolvedDirectLabelIds;
	}

	if (labelNames.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
		const labelResult = await (admin as any)
			.from("conversation_labels")
			.select("id")
			.eq("workspace_id", workspaceId)
			.in("name", labelNames);
		if (labelResult.error) {
			throw new Error(
				`resolve conversation label filters: ${labelResult.error.message}`,
			);
		}
		const resolvedLabelIds = (
			(labelResult.data ?? []) as Array<{ id: string }>
		).map((row) => row.id);
		if (resolvedLabelIds.length < labelNames.length) {
			return [];
		}
		labelIds = [...new Set([...labelIds, ...resolvedLabelIds])];
	}

	return labelIds;
};

export const filterConversationIdsByLabels = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	filter: ConversationLabelFilter,
): Promise<string[]> => {
	const labelIds = await resolveConversationLabelIds(
		admin,
		workspaceId,
		filter,
	);
	if (labelIds.length === 0) return [];
	// Workspace-filter links directly. conversation_label_links.workspace_id is
	// denormalized and enforced by BORD-732, so we no longer need a second
	// conversations `.in(id, matchedConversationIds)` scoping query. That second
	// query was one of the PostgREST URL-overflow sources for large labels.
	// biome-ignore lint/suspicious/noExplicitAny: conversation_label_links generated types may lag in deployments.
	const linksResult = await (admin as any)
		.from("conversation_label_links")
		.select("conversation_id, label_id")
		.eq("workspace_id", workspaceId)
		.in("label_id", labelIds);
	if (linksResult.error) {
		throw new Error(
			`filter conversations by labels: ${linksResult.error.message}`,
		);
	}

	const required = new Set(labelIds);
	const labelIdsByConversation = new Map<string, Set<string>>();
	for (const link of (linksResult.data ?? []) as Array<{
		conversation_id: string;
		label_id: string;
	}>) {
		if (!required.has(link.label_id)) continue;
		if (!labelIdsByConversation.has(link.conversation_id)) {
			labelIdsByConversation.set(link.conversation_id, new Set());
		}
		labelIdsByConversation.get(link.conversation_id)?.add(link.label_id);
	}

	return [...labelIdsByConversation.entries()]
		.filter(([, present]) => labelIds.every((labelId) => present.has(labelId)))
		.map(([conversationId]) => conversationId);
};

const POSTGREST_IN_SAFE_SIZE = 200;

type FilteredConversationIdPageInput = {
	readonly workspaceId: string;
	readonly labelIds: readonly string[];
	readonly assigneeIds: readonly string[];
	readonly limit: number;
	readonly offset?: number;
	readonly cursor?: ConversationCursor | null;
	readonly includeArchived?: boolean;
	readonly archivedOnly?: boolean;
	readonly groupsOnly?: boolean;
};

export const listFilteredConversationIdsPage = async (
	admin: SupabaseClient<Database>,
	input: FilteredConversationIdPageInput,
): Promise<string[]> => {
	// Avoid PostgREST GET URL overflows by doing label/assignee membership,
	// archive/group filtering, ordering, and pagination inside Postgres. The RPC
	// returns at most a URL-safe page of ids, so the follow-up
	// `conversations.in(id, ids)` stays small while preserving the existing
	// hydration path.
	const safeLimit = Math.min(Math.max(input.limit, 1), POSTGREST_IN_SAFE_SIZE);
	// biome-ignore lint/suspicious/noExplicitAny: RPC pending generated types.
	const result = await (admin as any).rpc("list_filtered_conversation_ids", {
		p_workspace_id: input.workspaceId,
		p_label_ids: input.labelIds.length > 0 ? input.labelIds : null,
		p_assignee_ids: input.assigneeIds.length > 0 ? input.assigneeIds : null,
		p_limit: safeLimit,
		p_offset: input.offset ?? 0,
		p_cursor_last_message_at: input.cursor?.lastMessageAt ?? null,
		p_cursor_id: input.cursor?.id ?? null,
		p_include_archived: input.includeArchived ?? false,
		p_archived_only: input.archivedOnly ?? false,
		p_groups_only: input.groupsOnly ?? false,
	});
	if (result.error) {
		throw new Error(`list filtered conversation ids: ${result.error.message}`);
	}
	return ((result.data ?? []) as Array<{ conversation_id: string }>).map(
		(row) => row.conversation_id,
	);
};

export const buildQuickActions = (
	conversation: Row<"conversations">,
	templates: readonly Template[],
	provider: ChannelProvider = "meta_whatsapp_cloud",
): Conversation["quickActions"] => {
	if (
		provider === "meta_whatsapp_cloud" &&
		!isServiceWindowOpen(
			conversation.service_window_state,
			conversation.service_window_closes_at,
		)
	) {
		const template = templates[0];
		return template
			? [
					{
						id: `template:${template.id}`,
						label: "Send template",
						description: `Use ${template.name}`,
						tone: "neutral",
						templateId: template.id,
					},
				]
			: [];
	}

	// No quick action for open conversations — the composer is always visible.
	return [];
};

const isMessageMissingFlowResponseMetadata = (row: MessageListPreviewRow) => {
	const payload = extractPayloadRecord(row.payload);
	const hasPayloadFlowResponse =
		sanitizeFlowResponseForInbox(payload?.flowResponseRedacted) !== undefined;
	return !hasPayloadFlowResponse && row.body === "Sent";
};

const getMissingFlowResponseMessageIds = (
	messageRows: readonly MessageListPreviewRow[],
): string[] =>
	messageRows.filter(isMessageMissingFlowResponseMetadata).map((row) => row.id);

const fetchFlowEventResponsesForMessageIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	messageIds: readonly string[],
): Promise<FlowEventResponseByMessageId> => {
	const uniqueMessageIds = [...new Set(messageIds)];
	const responsesByMessageId: FlowEventResponseByMessageId = new Map();
	if (uniqueMessageIds.length === 0) return responsesByMessageId;

	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flow_events generated types can lag migrations.
	const result = await (admin as any)
		.from("whatsapp_flow_events")
		.select("message_id, response_redacted")
		.eq("workspace_id", workspaceId)
		.eq("event_type", "flow.completed")
		.in("message_id", uniqueMessageIds)
		.order("created_at", { ascending: false });
	if (result.error) {
		throw new Error(`fetch flow response events: ${result.error.message}`);
	}

	for (const event of (result.data ?? []) as Array<Record<string, unknown>>) {
		const messageId = event.message_id;
		if (typeof messageId !== "string" || responsesByMessageId.has(messageId)) {
			continue;
		}
		const response = sanitizeFlowResponseForInbox(event.response_redacted);
		if (response) {
			responsesByMessageId.set(messageId, {
				response,
				isLegacyPayloadFallback: true,
			});
		}
	}

	return responsesByMessageId;
};

const fetchFlowEventResponsesForMessageRows = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	messageRows: readonly MessageListPreviewRow[],
): Promise<FlowEventResponseByMessageId> =>
	fetchFlowEventResponsesForMessageIds(
		admin,
		workspaceId,
		getMissingFlowResponseMessageIds(messageRows),
	);

export type ListConversationsOptions = ConversationLabelFilter & {
	readonly includeArchived?: boolean;
	readonly archivedOnly?: boolean;
	readonly assigneeIds?: readonly string[];
	readonly groupsOnly?: boolean;
	/**
	 * Offset list only (the inbox SSR page): with INBOX_SORT_KEY=inbox_sort_at,
	 * the first page is the first page of the keyset list's two-tier order
	 * (conversations-inbox-sort.ts). Ignored when the flag is off.
	 */
	readonly inboxSortOrder?: boolean;
};

export const listConversationsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
	options?: ListConversationsOptions,
): Promise<Conversation[]> => {
	const safeLimit = Math.min(limit, 500);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);

	const hasLabelFilter =
		uniqueNonEmpty(options?.labelIds).length > 0 ||
		uniqueNonEmpty(options?.labelNames).length > 0;
	const resolvedLabelIds = hasLabelFilter
		? await resolveConversationLabelIds(admin, resolvedWorkspaceId, {
				labelIds: options?.labelIds,
				labelNames: options?.labelNames,
			})
		: [];
	if (hasLabelFilter && resolvedLabelIds.length === 0) {
		return [];
	}
	const assigneeIds = uniqueNonEmpty(options?.assigneeIds);
	const hasAssigneeFilter = assigneeIds.length > 0;
	const usesServerSideMembershipFilter = hasLabelFilter || hasAssigneeFilter;

	if (
		options?.inboxSortOrder &&
		offset === 0 &&
		!options.archivedOnly &&
		!usesServerSideMembershipFilter &&
		isInboxSortKeyEnabled()
	) {
		try {
			const page = await listInboxSortKeyPage(admin, resolvedWorkspaceId, {
				limit: safeLimit,
				cursor: null,
				labelIds: [],
				assigneeIds: [],
				includeArchived: options.includeArchived,
				groupsOnly: options.groupsOnly,
			});
			return hydrateConversationRows(admin, resolvedWorkspaceId, page.rows);
		} catch (error) {
			if (!(error instanceof InboxSortKeyUnavailableError)) throw error;
			markInboxSortKeyUnavailable(error);
		}
	}

	// By default exclude archived; options override for archive drawer
	let query = admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("last_message_at", { ascending: false })
		.order("id", { ascending: false });
	let paginationApplied = false;
	if (usesServerSideMembershipFilter) {
		const paginatedIds = await listFilteredConversationIdsPage(admin, {
			workspaceId: resolvedWorkspaceId,
			labelIds: resolvedLabelIds,
			assigneeIds,
			limit: safeLimit,
			offset,
			includeArchived: options?.includeArchived,
			archivedOnly: options?.archivedOnly,
			groupsOnly: options?.groupsOnly,
		});
		if (paginatedIds.length === 0) return [];
		query = query.in("id", paginatedIds);
		paginationApplied = true;
	}

	const archiveQuery = asConversationArchiveQuery(query);
	if (options?.archivedOnly) {
		query = archiveQuery.not("archived_at", "is", null);
	} else if (!options?.includeArchived) {
		query = archiveQuery.is("archived_at", null);
	}
	if (options?.groupsOnly) {
		// Group support is intentionally metadata-backed first so we can import
		// Meta Groups API conversations before generated types include a
		// first-class conversation_type column.
		query = query.or(CONVERSATION_GROUP_METADATA_OR);
	}
	query = paginationApplied
		? query
		: query.range(offset, offset + safeLimit - 1);
	const conversationResult = await query;
	const conversationRows = expectData(
		conversationResult.data,
		conversationResult.error,
		"list conversations",
	);

	return hydrateConversationRows(admin, resolvedWorkspaceId, conversationRows);
};

// Per-conversation message fetch capped to the latest single message.
//
// BORD-521: the conversation-list UI only renders the latest message
// preview per row. Hydrating up to 50 messages per conversation × 250
// conversations on every SSR paid for ~12,500 message rows that were
// then thrown away by the renderer. We now fetch exactly the latest
// message per conversation; the open thread is re-hydrated separately
// via getConversationByIdFromSupabase / the per-conversation messages
// API, which still returns the full history.
//
// Historical context: an earlier .in(conversationIds) query without
// .limit() ran into PostgREST max_rows=1000 and silently dropped the
// newest tails of active threads. We keep the per-conversation parallel
// fetch shape (batched to protect the connection pool) but cap each
// query at LIST_PREVIEW_MESSAGES_PER_CONVERSATION = 1 row.
const LIST_PREVIEW_MESSAGES_PER_CONVERSATION = 1;
// Batch in groups of 20 to avoid overwhelming the DB connection pool.
const LIST_PREVIEW_BATCH_SIZE = 20;

const fetchListPreviewRowsPerConversation = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, MessageListPreviewRow[]>> => {
	const rowsByConversation = new Map<string, MessageListPreviewRow[]>();
	for (let i = 0; i < conversationIds.length; i += LIST_PREVIEW_BATCH_SIZE) {
		const batch = conversationIds.slice(i, i + LIST_PREVIEW_BATCH_SIZE);
		const results = await Promise.all(
			batch.map((cid) =>
				messageReadClient(admin)
					.from("messages")
					.select(MESSAGE_LIST_PREVIEW_COLUMNS)
					.eq("workspace_id", resolvedWorkspaceId)
					.eq("conversation_id", cid)
					.order("created_at", { ascending: false })
					.limit(LIST_PREVIEW_MESSAGES_PER_CONVERSATION),
			),
		);
		for (let j = 0; j < batch.length; j++) {
			const cid = batch[j];
			const result = results[j];
			if (cid && result && !result.error && result.data) {
				// Reverse to restore chronological (ASC) order for rendering.
				rowsByConversation.set(
					cid,
					[...result.data].reverse() as MessageListPreviewRow[],
				);
			}
		}
	}
	return rowsByConversation;
};

// INBOX_PREVIEW_EMBED=1: the same previews from ONE embedded read per chunk of
// up to 200 conversations instead of one messages read per conversation
// (250 rows = 250 reads in 13 sequential batches of 20). PostgREST resolves
// `messages` through messages_conversation_id_fkey and applies the
// `messages.order` / `messages.limit` modifiers per conversation (a lateral
// read on idx_messages_conversation_created), so each conversation still gets
// exactly its newest row and max_rows does not cut across the chunk. 200 ids
// keep the URL in the size of the list's other `.in("conversation_id")` reads.
// The DB_BACKEND=bridge PostgREST (v14.18 behind nginx, same schema) serves the
// same query. A chunk whose read fails falls back to the per-conversation
// reads, so the list never loses its previews.
const LIST_PREVIEW_EMBED_CHUNK_SIZE = 200;
const LIST_PREVIEW_EMBED_SELECT = `id, messages!messages_conversation_id_fkey(${MESSAGE_LIST_PREVIEW_COLUMNS})`;

let warnedListPreviewEmbedFallback = false;

const fetchListPreviewRowsEmbeddedChunk = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, MessageListPreviewRow[]>> => {
	// biome-ignore lint/suspicious/noExplicitAny: an embedded select with referenced-table modifiers is not modelled by the generated types.
	const result = await (admin as any)
		.from("conversations")
		.select(LIST_PREVIEW_EMBED_SELECT)
		.eq("workspace_id", resolvedWorkspaceId)
		.in("id", [...conversationIds])
		.eq("messages.workspace_id", resolvedWorkspaceId)
		.order("created_at", { referencedTable: "messages", ascending: false })
		.limit(LIST_PREVIEW_MESSAGES_PER_CONVERSATION, {
			referencedTable: "messages",
		});
	const rows = result.data as Array<{
		readonly id: string;
		readonly messages?: MessageListPreviewRow[] | null;
	}> | null;
	if (
		result.error ||
		!Array.isArray(rows) ||
		!rows.every((row) => Array.isArray(row.messages))
	) {
		if (!warnedListPreviewEmbedFallback) {
			warnedListPreviewEmbedFallback = true;
			console.warn(
				`[inbox-preview-embed] embedded preview read failed (${result.error?.code ?? "unexpected shape"}: ${result.error?.message ?? "no messages array"}); using one read per conversation`,
			);
		}
		return fetchListPreviewRowsPerConversation(
			admin,
			resolvedWorkspaceId,
			conversationIds,
		);
	}
	const messagesByConversation = new Map(
		rows.map((row) => [row.id, row.messages ?? []]),
	);
	// Every id gets an entry, like the per-conversation reads (an id outside
	// the workspace matched no messages there either).
	return new Map(
		conversationIds.map((cid) => [
			cid,
			// Reverse to restore chronological (ASC) order for rendering.
			[...(messagesByConversation.get(cid) ?? [])].reverse(),
		]),
	);
};

const fetchListPreviewRowsEmbedded = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, MessageListPreviewRow[]>> => {
	const chunks: string[][] = [];
	for (
		let i = 0;
		i < conversationIds.length;
		i += LIST_PREVIEW_EMBED_CHUNK_SIZE
	) {
		chunks.push(conversationIds.slice(i, i + LIST_PREVIEW_EMBED_CHUNK_SIZE));
	}
	const chunkResults = await Promise.all(
		chunks.map((chunk) =>
			fetchListPreviewRowsEmbeddedChunk(admin, resolvedWorkspaceId, chunk),
		),
	);
	return new Map(chunkResults.flatMap((chunkRows) => [...chunkRows]));
};

/** Test hook: the embed fallback warning is logged once per process. */
export const resetListPreviewEmbedFallbackWarningForTests = () => {
	warnedListPreviewEmbedFallback = false;
};

const fetchListPreviewRows = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	conversationIds: readonly string[],
): Promise<{
	readonly rowsByConversation: Map<string, MessageListPreviewRow[]>;
	readonly flowEventResponses: FlowEventResponseByMessageId;
}> => {
	const rowsByConversation = isInboxPreviewEmbedEnabled()
		? await fetchListPreviewRowsEmbedded(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			)
		: await fetchListPreviewRowsPerConversation(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			);
	const missingFlowResponseMessageRows = [
		...rowsByConversation.values(),
	].flatMap((rows) => rows.filter(isMessageMissingFlowResponseMetadata));

	const flowEventResponses = await fetchFlowEventResponsesForMessageRows(
		admin,
		resolvedWorkspaceId,
		missingFlowResponseMessageRows,
	);
	return { rowsByConversation, flowEventResponses };
};

// The first CTWA referral message per listed conversation, so the list can
// expose first-touch ad attribution without hydrating entire threads.
const fetchListReferralRowsByConversation = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, MessageCtwaReferralRow[]>> => {
	const referralRowsByConversation = new Map<
		string,
		MessageCtwaReferralRow[]
	>();
	if (conversationIds.length === 0) {
		return referralRowsByConversation;
	}
	const referralRowsResult = await admin
		.from("messages")
		.select(MESSAGE_CTWA_REFERRAL_COLUMNS)
		.eq("workspace_id", resolvedWorkspaceId)
		.eq("direction", "inbound")
		.in("conversation_id", [...conversationIds])
		.order("created_at", { ascending: true })
		.limit(1000);
	if (!referralRowsResult.error && referralRowsResult.data) {
		for (const row of referralRowsResult.data as MessageCtwaReferralRow[]) {
			referralRowsByConversation.set(row.conversation_id, [
				...(referralRowsByConversation.get(row.conversation_id) ?? []),
				row,
			]);
		}
	}
	return referralRowsByConversation;
};

// BORD-405: pull enriched Meta Ads metadata for each conversation. Falls back
// gracefully when the table or columns are missing (early-staging
// environments) — we only annotate, never fail the list query.
const fetchListAttributionEnrichmentByConversation = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, AttributionEnrichmentRow>> => {
	const attributionEnrichmentByConversation = new Map<
		string,
		AttributionEnrichmentRow
	>();
	if (conversationIds.length === 0) {
		return attributionEnrichmentByConversation;
	}
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const attributionResult = await (admin as any)
		.from("conversation_attributions")
		.select(ATTRIBUTION_ENRICHMENT_COLUMNS)
		.eq("workspace_id", resolvedWorkspaceId)
		.in("conversation_id", [...conversationIds])
		// Ascending so the FIRST row kept per conversation is the earliest
		// (origin) ad. The top card is pinned to the ad the customer first
		// arrived from; subsequent ads surface as inline boxes in the thread.
		.order("first_seen_at", { ascending: true });
	if (!attributionResult.error && Array.isArray(attributionResult.data)) {
		for (const row of attributionResult.data as AttributionEnrichmentRow[]) {
			if (!attributionEnrichmentByConversation.has(row.conversation_id)) {
				attributionEnrichmentByConversation.set(row.conversation_id, row);
			}
		}
	}
	return attributionEnrichmentByConversation;
};

const fetchListCampaignSummaries = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	campaignIds: readonly string[],
): Promise<Map<string, ConversationCampaignSummary>> => {
	const campaignMap = new Map<string, ConversationCampaignSummary>();
	if (campaignIds.length === 0) {
		return campaignMap;
	}
	const campaignResult = await admin
		.from("campaigns")
		.select("id, name")
		.eq("workspace_id", resolvedWorkspaceId)
		.in("id", [...campaignIds]);
	if (!campaignResult.error && campaignResult.data) {
		for (const campaign of campaignResult.data) {
			campaignMap.set(campaign.id, { id: campaign.id, name: campaign.name });
		}
	}
	return campaignMap;
};

// Shared hydration for the conversation-list paths (offset + keyset). Takes the
// already-fetched, already-ordered conversation rows and enriches them with the
// per-row message preview, assignees, attribution, labels, reviews, channels and
// campaign summaries. Extracted so listConversationsFromSupabase (offset) and
// listConversationsKeyset (cursor) share identical hydration behavior.
const hydrateConversationRows = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	conversationRows: readonly Row<"conversations">[],
): Promise<Conversation[]> => {
	const conversationIds = conversationRows.map(
		(conversation) => conversation.id,
	);
	const campaignIds = [
		...new Set(
			conversationRows
				.map(
					(conversation) =>
						readConversationActionColumns(conversation).campaignId,
				)
				.filter((id): id is string => typeof id === "string"),
		),
	];

	// BORD-1097 (API-02): every stage depends only on conversationRows, so
	// they load together; the critical path is the preview batches plus their
	// flow-response lookup (INBOX_PREVIEW_EMBED=1: one embedded read per 200
	// rows instead of batches of 20). INBOX_PARALLEL_HYDRATE=0 restores the
	// serial order.
	const [
		contactsById,
		templates,
		previews,
		assigneesByConversation,
		referralRowsByConversation,
		attributionEnrichmentByConversation,
		labelsByConversation,
		activeReviewsByConversation,
		pendingGbAgentDraftsByConversation,
		activeFlagsByConversation,
		channelsById,
		campaignMap,
		replyTriageByConversation,
	] = await runIndependentLoads([
		() =>
			fetchContactsByIds(
				admin,
				conversationRows.map((conversation) => conversation.contact_id),
			),
		() => fetchHydrationTemplatesForWorkspace(admin, resolvedWorkspaceId),
		() => fetchListPreviewRows(admin, resolvedWorkspaceId, conversationIds),
		// Fetch workspace member info for assignees. The new additive assignment
		// table is optional until the migration has landed everywhere, so fall
		// back to the legacy conversations.assignee_user_id column if it fails.
		() =>
			fetchAssigneesForConversationRows(
				admin,
				resolvedWorkspaceId,
				conversationRows,
			),
		() =>
			fetchListReferralRowsByConversation(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			),
		() =>
			fetchListAttributionEnrichmentByConversation(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			),
		() =>
			fetchConversationLabelsByConversationIds(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			),
		() =>
			fetchActiveReviewRequestsByConversationIds(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			),
		() =>
			fetchPendingGbAgentDraftsByConversationIds(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			),
		() =>
			fetchActiveConversationFlags(admin, resolvedWorkspaceId, conversationIds),
		() =>
			fetchConversationChannelsByIds(
				admin,
				resolvedWorkspaceId,
				conversationRows.map((conversation) => conversation.channel_id),
			),
		() => fetchListCampaignSummaries(admin, resolvedWorkspaceId, campaignIds),
		() =>
			fetchReplyTriageByConversation(
				admin,
				resolvedWorkspaceId,
				conversationIds,
			),
	]);

	const messagesByConversation = new Map<string, Message[]>();
	for (const [cid, rows] of previews.rowsByConversation) {
		messagesByConversation.set(
			cid,
			rows.map((row) =>
				mapMessageRow(row, previews.flowEventResponses, templates),
			),
		);
	}

	return conversationRows.map((conversation) => {
		const contact = contactsById.get(conversation.contact_id);
		if (!contact) {
			throw new Error(
				`conversation ${conversation.id} references missing contact ${conversation.contact_id}`,
			);
		}

		const tags = buildConversationTagsFromLabels(
			conversation.id,
			labelsByConversation.get(conversation.id) ?? [],
		);

		const actionColumns = readConversationActionColumns(conversation);
		const assignees = assigneesByConversation.get(conversation.id) ?? [];
		const assignee = assignees[0];
		const channel = mapConversationChannelSummary(
			channelsById.get(conversation.channel_id),
			conversation.channel_id,
		);

		return {
			id: conversation.id,
			contact,
			channel,
			subject: conversation.subject,
			assignmentStatus: assignees.length > 0 ? "assigned" : "unassigned",
			status: mapConversationStatus(conversation, channel.provider),
			assignee,
			assignees,
			queue: conversation.queue,
			unreadCount: conversation.unread_count,
			lastMessageAt: conversation.last_message_at,
			...withInboxSortAt(conversation),
			campaign: actionColumns.campaignId
				? (campaignMap.get(actionColumns.campaignId) ?? {
						id: actionColumns.campaignId,
						name: "Campaign",
					})
				: null,
			attribution: mergeEnrichedAttribution(
				readCtwaAttributionFromMessages(
					referralRowsByConversation.get(conversation.id),
				),
				attributionEnrichmentByConversation.get(conversation.id),
			),
			review: mapConversationReviewState(
				activeReviewsByConversation.get(conversation.id),
			),
			gbAgentDraft:
				pendingGbAgentDraftsByConversation.get(conversation.id) ?? null,
			activeFlags: (activeFlagsByConversation.get(conversation.id) ?? []).map(
				(flag) => ({
					id: flag.id,
					ruleId: flag.ruleId,
					matchText: flag.matchText,
					color: flag.color,
					behavior: flag.behavior,
					activatedAt: flag.activatedAt,
				}),
			),
			replyTriage: toConversationReplyTriage(
				replyTriageByConversation.get(conversation.id),
			),
			// clientContext intentionally omitted on the list path so the inbox
			// cache does not persist PII (kids ages, prices) and the merge
			// reducer can distinguish a list refresh from an authoritative
			// direct-hydration null (which clears the bio card on server-side
			// snapshot deletion). The card is hydrated only by
			// getConversationByIdFromSupabase / markConversationReadInSupabase.
			isGroup: isGroupConversationRow(conversation),
			group: mapGroupConversationSummary(conversation),
			serviceWindowClosesAt: resolveServiceWindowClosesAt(conversation),
			serviceWindowState: conversation.service_window_state,
			draftError: undefined,
			tags,
			notes: [],
			quickActions: buildQuickActions(
				conversation,
				templates,
				channel.provider,
			),
			messages: messagesByConversation.get(conversation.id) ?? [],
			pinnedAt: actionColumns.pinnedAt,
			mutedUntil: actionColumns.mutedUntil,
			robotPausedUntil: actionColumns.robotPausedUntil,
			closedAt: actionColumns.closedAt,
			archivedAt: actionColumns.archivedAt,
		};
	});
};

export const listConversationsByLabelsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
	options: ListConversationsOptions,
): Promise<Conversation[]> =>
	listConversationsFromSupabase(admin, limit, offset, workspaceId, options);

// ─── Keyset (cursor) pagination ─────────────────────────────────────────────
//
// BORD: the offset-based conversation list re-fetched already-seen rows whenever
// realtime reordered the list (a new message bumps a conversation to the top),
// so "load more" merged duplicates and appeared to load nothing — and nothing
// loaded past the 250-row offset window at all. Keyset pagination orders by
// (last_message_at DESC, id DESC) and pages with WHERE (last_message_at, id) <
// (cursor.lastMessageAt, cursor.id), which is immune to reordering and has no
// ceiling. All label / assignee / groups / archive filters are honored exactly
// as in listConversationsFromSupabase.

export type ConversationCursor = {
	/**
	 * Keyset value of the page's order: last_message_at in the recency order;
	 * with INBOX_SORT_KEY=inbox_sort_at, inbox_sort_at in the main tier and
	 * last_message_at in the unsorted tier.
	 */
	readonly lastMessageAt: string;
	readonly id: string;
	/**
	 * v0.18.205: the order this cursor belongs to. Absent = the recency order;
	 * "main" / "unsorted" = the two tiers of the INBOX_SORT_KEY=inbox_sort_at
	 * order ("unsorted": conversations without inbox activity yet).
	 */
	readonly tier?: "main" | "unsorted";
};

const DEFAULT_KEYSET_LIMIT = 40;
const MAX_KEYSET_LIMIT = 500;
// Shared PostgREST OR-filter matching group conversations across the metadata
// shapes we've written historically. Used by BOTH the recency page and the
// BORD-914 unread overlay — keep them byte-identical or the overlay will
// disagree with the main window about what a "group" is.
const CONVERSATION_GROUP_METADATA_OR =
	"metadata->>chatType.eq.group,metadata->>conversationType.eq.group,metadata->>type.eq.group,metadata->>isGroup.eq.true";
// BORD-914: hard fuse on the first-page unread overlay query. Bounded by
// operator workload in practice — a workspace sitting on 500+ unread,
// non-archived conversations has an operational problem no inbox ordering can
// fix, and the fuse keeps the overlay from ever fetching unbounded rows.
const UNREAD_OVERLAY_LIMIT = 500;
// Active flags are durable operator state, not merely a recency signal. Keep a
// separate bounded overlay so a flagged conversation whose last chat is older
// than the ordinary keyset window can still be sent to the top on page one.
const ACTIVE_FLAG_OVERLAY_LIMIT = 500;

// BORD-914 pure boundaries, exported for unit tests (mirrors the
// computeNextConversationCursor testing approach: lock the decision/merge
// logic here; the query plumbing is exercised by API route tests).
export const shouldFetchUnreadOverlay = (opts: {
	readonly cursor?: ConversationCursor | null;
	readonly archivedOnly?: boolean;
	readonly usesServerSideMembershipFilter: boolean;
}): boolean =>
	!opts.cursor && !opts.archivedOnly && !opts.usesServerSideMembershipFilter;

export const shouldFetchActiveFlagOverlay = shouldFetchUnreadOverlay;

export const mergeUnreadOverlayRows = <T extends { readonly id: string }>(
	recencyRows: readonly T[],
	overlayRows: readonly T[],
	// Hydration fuse: hydrateConversationRows fans out per-conversation
	// preview queries and .in(id) lookups whose URL length grows with row
	// count; the repo's own PostgREST safety ceiling is ~200 ids and the
	// pre-BORD-914 worst case was MAX_KEYSET_LIMIT (500) rows. The combined
	// recency+overlay set must never exceed that pre-existing envelope, so
	// overlay rows are appended only up to maxTotal. Overlay rows beyond the
	// cap are dropped (they surface later via keyset paging) — a partially
	// covered unread backlog beats a 414/pool-exhaustion 500 on page one.
	maxTotal: number = MAX_KEYSET_LIMIT,
): T[] => {
	const recencyPageIds = new Set(recencyRows.map((row) => row.id));
	const merged = [...recencyRows];
	for (const row of overlayRows) {
		if (merged.length >= Math.max(recencyRows.length, maxTotal)) break;
		if (recencyPageIds.has(row.id)) continue;
		recencyPageIds.add(row.id);
		merged.push(row);
	}
	return merged;
};

// Active flags must not disappear merely because the ordinary recency page is
// full. Reserve bounded room for flag-only rows, retain a prefix of recency
// rows, and return that prefix separately so the next cursor continues after
// it rather than skipping the recency rows displaced by the overlay.
export const mergeActiveFlagOverlayRows = <T extends { readonly id: string }>(
	recencyRows: readonly T[],
	activeFlagRows: readonly T[],
	maxTotal: number = MAX_KEYSET_LIMIT,
): { rows: T[]; recencyRowsForCursor: T[] } => {
	const recencyIds = new Set(recencyRows.map((row) => row.id));
	const seenActiveIds = new Set<string>();
	const activeOnlyCount = activeFlagRows.reduce((count, row) => {
		if (seenActiveIds.has(row.id)) return count;
		seenActiveIds.add(row.id);
		return recencyIds.has(row.id) ? count : count + 1;
	}, 0);
	// When recency rows exist, always retain at least one as the keyset cursor
	// boundary. Without that boundary the next page could repeat or skip rows.
	const reservedForActiveOnly = Math.min(
		activeOnlyCount,
		recencyRows.length > 0 ? Math.max(0, maxTotal - 1) : maxTotal,
	);
	const recencyRowsForCursor = recencyRows.slice(
		0,
		recencyRows.length > 0 ? Math.max(1, maxTotal - reservedForActiveOnly) : 0,
	);
	return {
		rows: mergeUnreadOverlayRows(
			recencyRowsForCursor,
			activeFlagRows,
			maxTotal,
		),
		recencyRowsForCursor,
	};
};

export const computeNextConversationCursorAfterOverlay = (
	fetchedRecencyRows: readonly Row<"conversations">[],
	recencyRowsForCursor: readonly Row<"conversations">[],
	pageLimit: number,
): ConversationCursor | null => {
	if (recencyRowsForCursor.length === 0) return null;
	// An overlay can deliberately displace part of a partial source page. That
	// displaced suffix still needs a later keyset request, even though the source
	// query itself returned fewer rows than its requested limit.
	if (
		recencyRowsForCursor.length < fetchedRecencyRows.length ||
		fetchedRecencyRows.length === pageLimit
	) {
		const last = recencyRowsForCursor[recencyRowsForCursor.length - 1];
		return { lastMessageAt: last.last_message_at, id: last.id };
	}
	return null;
};

// BORD-914 first-page overlays, shared by both keyset orderings.
const loadActiveFlagOverlayRows = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	groupsOnly: boolean | undefined,
): Promise<Row<"conversations">[]> => {
	// Query instances first rather than joining the one-to-many table from
	// conversations. That keeps this bounded by activation recency, avoids
	// duplicate conversation rows when several rules match, and is backed by
	// conversation_flag_instances_active_overlay_idx.
	// biome-ignore lint/suspicious/noExplicitAny: additive migration lags generated types.
	const activeFlagInstances = await (admin as any)
		.from("conversation_flag_instances")
		.select("conversation_id")
		.eq("workspace_id", resolvedWorkspaceId)
		.is("deactivated_at", null)
		.order("activated_at", { ascending: false })
		.limit(ACTIVE_FLAG_OVERLAY_LIMIT);
	if (activeFlagInstances.error) {
		throw new Error(
			`list conversations active flag overlay: ${activeFlagInstances.error.message}`,
		);
	}
	const activeFlagConversationIds: string[] = Array.from(
		new Set(
			(activeFlagInstances.data ?? [])
				.map((row: { conversation_id?: string }) => row.conversation_id)
				.filter((id: string | undefined): id is string => Boolean(id)),
		),
	);
	if (activeFlagConversationIds.length === 0) return [];
	let activeFlagQuery = admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.in("id", activeFlagConversationIds);
	activeFlagQuery = asConversationArchiveQuery(activeFlagQuery).is(
		"archived_at",
		null,
	);
	if (groupsOnly) {
		activeFlagQuery = activeFlagQuery.or(CONVERSATION_GROUP_METADATA_OR);
	}
	activeFlagQuery = activeFlagQuery
		.order("last_message_at", { ascending: false })
		.order("id", { ascending: false });
	const activeFlagResult = await activeFlagQuery;
	return expectData(
		activeFlagResult.data,
		activeFlagResult.error,
		"list conversations active flag overlay rows",
	);
};

const loadUnreadOverlayRows = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	groupsOnly: boolean | undefined,
): Promise<Row<"conversations">[]> => {
	let overlayQuery = admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.gt("unread_count", 0);
	overlayQuery = asConversationArchiveQuery(overlayQuery).is(
		"archived_at",
		null,
	);
	if (groupsOnly) {
		overlayQuery = overlayQuery.or(CONVERSATION_GROUP_METADATA_OR);
	}
	overlayQuery = overlayQuery
		.order("last_message_at", { ascending: false })
		.order("id", { ascending: false })
		.limit(UNREAD_OVERLAY_LIMIT);
	const overlayResult = await overlayQuery;
	return expectData(
		overlayResult.data,
		overlayResult.error,
		"list conversations unread overlay",
	);
};

// v0.18.205: the keyset list in the two-tier inbox_sort_at order. Same
// overlays, merge and hydration as the recency order below; only the page
// read and its cursor differ. Each page is one indexed range read per tier.
const listConversationsKeysetByInboxSortKey = async (
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	input: {
		readonly pageLimit: number;
		readonly cursor: ConversationCursor | null;
		readonly labelIds: readonly string[];
		readonly assigneeIds: readonly string[];
		readonly includeArchived?: boolean;
		readonly groupsOnly?: boolean;
		readonly fetchOverlay: boolean;
	},
): Promise<{
	conversations: Conversation[];
	nextCursor: ConversationCursor | null;
}> => {
	const [page, activeFlagOverlayRows, overlayRows] = await runIndependentLoads([
		() =>
			listInboxSortKeyPage(admin, resolvedWorkspaceId, {
				limit: input.pageLimit,
				cursor: input.cursor,
				labelIds: input.labelIds,
				assigneeIds: input.assigneeIds,
				includeArchived: input.includeArchived,
				groupsOnly: input.groupsOnly,
			}),
		() =>
			input.fetchOverlay
				? loadActiveFlagOverlayRows(
						admin,
						resolvedWorkspaceId,
						input.groupsOnly,
					)
				: Promise.resolve([] as Row<"conversations">[]),
		() =>
			input.fetchOverlay
				? loadUnreadOverlayRows(admin, resolvedWorkspaceId, input.groupsOnly)
				: Promise.resolve([] as Row<"conversations">[]),
	]);
	const activeFlagOverlay = mergeActiveFlagOverlayRows(
		page.rows,
		activeFlagOverlayRows,
	);
	const combinedRows = mergeUnreadOverlayRows(
		activeFlagOverlay.rows,
		overlayRows,
	);
	const conversations = await hydrateConversationRows(
		admin,
		resolvedWorkspaceId,
		combinedRows,
	);
	return {
		conversations,
		nextCursor: computeInboxSortKeyCursorAfterOverlay(
			page,
			activeFlagOverlay.recencyRowsForCursor,
		),
	};
};

export const listConversationsKeyset = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	opts: {
		readonly limit?: number;
		readonly cursor?: ConversationCursor | null;
	} & ListConversationsOptions = {},
): Promise<{
	conversations: Conversation[];
	nextCursor: ConversationCursor | null;
}> => {
	const safeLimit = Math.min(
		Math.max(opts.limit ?? DEFAULT_KEYSET_LIMIT, 1),
		MAX_KEYSET_LIMIT,
	);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	const hasLabelFilter =
		uniqueNonEmpty(opts.labelIds).length > 0 ||
		uniqueNonEmpty(opts.labelNames).length > 0;
	const resolvedLabelIds = hasLabelFilter
		? await resolveConversationLabelIds(admin, resolvedWorkspaceId, {
				labelIds: opts.labelIds,
				labelNames: opts.labelNames,
			})
		: [];
	if (hasLabelFilter && resolvedLabelIds.length === 0) {
		return { conversations: [], nextCursor: null };
	}
	const assigneeIds = uniqueNonEmpty(opts.assigneeIds);
	const hasAssigneeFilter = assigneeIds.length > 0;
	const usesServerSideMembershipFilter = hasLabelFilter || hasAssigneeFilter;
	const pageLimit = usesServerSideMembershipFilter
		? Math.min(safeLimit, POSTGREST_IN_SAFE_SIZE)
		: safeLimit;

	// v0.18.205: cursors carry their order (tier set = the inbox_sort_at order,
	// untagged = the recency order below). A cursor from the other order, e.g.
	// across a flag change or a fallback, restarts the list from its first
	// page instead of being read as this order's key.
	const recencyCursor =
		opts.cursor && opts.cursor.tier === undefined ? opts.cursor : null;
	const sortKeyCursor =
		opts.cursor && opts.cursor.tier !== undefined ? opts.cursor : null;

	// v0.18.205: with INBOX_SORT_KEY=inbox_sort_at, page the two-tier order
	// (conversations-inbox-sort.ts). The archive drawer keeps recency order.
	// Falls back to the order below when the migration is not applied; a
	// missing label/assignee RPC only affects those views.
	const sortKeyOrder = usesServerSideMembershipFilter
		? isInboxSortKeyFilteredEnabled()
		: isInboxSortKeyEnabled();
	if (!opts.archivedOnly && sortKeyOrder) {
		try {
			return await listConversationsKeysetByInboxSortKey(
				admin,
				resolvedWorkspaceId,
				{
					pageLimit,
					cursor: sortKeyCursor,
					labelIds: resolvedLabelIds,
					assigneeIds,
					includeArchived: opts.includeArchived,
					groupsOnly: opts.groupsOnly,
					fetchOverlay: shouldFetchUnreadOverlay({
						cursor: sortKeyCursor,
						archivedOnly: opts.archivedOnly,
						usesServerSideMembershipFilter,
					}),
				},
			);
		} catch (error) {
			if (!(error instanceof InboxSortKeyUnavailableError)) throw error;
			markInboxSortKeyUnavailable(error);
		}
	}

	let query = admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId);
	if (usesServerSideMembershipFilter) {
		const paginatedIds = await listFilteredConversationIdsPage(admin, {
			workspaceId: resolvedWorkspaceId,
			labelIds: resolvedLabelIds,
			assigneeIds,
			limit: safeLimit,
			cursor: recencyCursor,
			includeArchived: opts.includeArchived,
			archivedOnly: opts.archivedOnly,
			groupsOnly: opts.groupsOnly,
		});
		if (paginatedIds.length === 0) {
			return { conversations: [], nextCursor: null };
		}
		query = query.in("id", paginatedIds);
	}

	const archiveQuery = asConversationArchiveQuery(query);
	if (opts.archivedOnly) {
		query = archiveQuery.not("archived_at", "is", null);
	} else if (!opts.includeArchived) {
		query = archiveQuery.is("archived_at", null);
	}
	if (opts.groupsOnly) {
		query = query.or(CONVERSATION_GROUP_METADATA_OR);
	}

	if (!usesServerSideMembershipFilter && recencyCursor) {
		query = query.or(
			`last_message_at.lt.${recencyCursor.lastMessageAt},and(last_message_at.eq.${recencyCursor.lastMessageAt},id.lt.${recencyCursor.id})`,
		);
	}

	query = query
		.order("last_message_at", { ascending: false })
		.order("id", { ascending: false })
		.limit(safeLimit);

	// BORD-914: unread overlay on the FIRST page only. The recency window
	// (last_message_at DESC, id DESC, LIMIT safeLimit) can cut off unread
	// conversations that last received a message before the window frontier —
	// the client sorts unread-first but only among rows it has loaded, so an
	// old unread conversation was simply invisible. On the first page (no
	// cursor) we run a second bounded query for all unread, non-archived
	// conversations and append the ones the recency page missed.
	//
	// The overlay deliberately does NOT run when:
	// - a cursor is set: overlay rows must never distort keyset paging, and
	//   the first page already surfaced every unread conversation;
	// - archivedOnly: the archive drawer is a historical view;
	// - a label/assignee membership filter is active
	//   (usesServerSideMembershipFilter): filtered views are deliberate
	//   narrow views, and the filtered-id helper has its own PostgREST .in()
	//   size limits that an overlay would compound.
	const fetchOverlay = shouldFetchUnreadOverlay({
		cursor: recencyCursor,
		archivedOnly: opts.archivedOnly,
		usesServerSideMembershipFilter,
	});
	// BORD-1097 (API-02): neither overlay depends on the recency page, so the
	// page and both overlays load together.
	const [conversationResult, activeFlagOverlayRows, overlayRows] =
		await runIndependentLoads([
			() => query,
			() =>
				fetchOverlay
					? loadActiveFlagOverlayRows(
							admin,
							resolvedWorkspaceId,
							opts.groupsOnly,
						)
					: Promise.resolve([] as Row<"conversations">[]),
			() =>
				fetchOverlay
					? loadUnreadOverlayRows(admin, resolvedWorkspaceId, opts.groupsOnly)
					: Promise.resolve([] as Row<"conversations">[]),
		]);
	const conversationRows = expectData(
		conversationResult.data,
		conversationResult.error,
		"list conversations keyset",
	);

	// Return order: recency page first (existing order), then overlay-only
	// rows (already last_message_at DESC, id DESC), deduped by id and capped
	// so the combined hydration set never exceeds the pre-overlay worst case
	// (MAX_KEYSET_LIMIT) — see mergeUnreadOverlayRows. The client re-sorts by
	// priority (unread first) anyway.
	// Flags have a stronger delivery guarantee than the unread overlay: they are
	// explicitly configured to "Send to top". Merge them first, then use any
	// remaining hydration budget for unread rows. nextCursor remains derived
	// from conversationRows below, so neither overlay changes keyset paging.
	const activeFlagOverlay = mergeActiveFlagOverlayRows(
		conversationRows,
		activeFlagOverlayRows,
	);
	const combinedRows = mergeUnreadOverlayRows(
		activeFlagOverlay.rows,
		overlayRows,
	);
	const conversations = await hydrateConversationRows(
		admin,
		resolvedWorkspaceId,
		combinedRows,
	);

	// nextCursor is computed from the recency-page rows ONLY so overlay rows
	// never distort keyset paging. Overlay rows older than the frontier will
	// be re-encountered by later keyset pages; the client merge dedupes by id.
	const nextCursor = computeNextConversationCursorAfterOverlay(
		conversationRows,
		activeFlagOverlay.recencyRowsForCursor,
		pageLimit,
	);
	return { conversations, nextCursor };
};

// Compute the next keyset cursor from a fetched page. The cursor is the last row
// of the page IFF the page was full (row count === limit); a partial page means
// the end was reached, so nextCursor is null.
export const computeNextConversationCursor = (
	rows: readonly Row<"conversations">[],
	limit: number,
): ConversationCursor | null => {
	if (rows.length < limit || rows.length === 0) {
		return null;
	}
	const last = rows[rows.length - 1];
	return { lastMessageAt: last.last_message_at, id: last.id };
};

const normalizeMessageLimit = (limit: number | undefined) => {
	if (!Number.isFinite(limit ?? 50)) return 50;
	return Math.max(1, Math.min(Math.trunc(limit ?? 50), 200));
};

const sortMessageRowsAscending = (rows: readonly MessageThreadRow[]) =>
	[...rows].sort((left, right) => {
		const createdComparison = left.created_at.localeCompare(right.created_at);
		return createdComparison === 0
			? left.id.localeCompare(right.id)
			: createdComparison;
	});

export const listConversationMessagesFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: ListConversationMessagesInput,
): Promise<ConversationMessagesPage | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId: input.workspaceId },
	);
	const conversationCheck = admin
		.from("conversations")
		.select("id")
		.eq("workspace_id", resolvedWorkspaceId)
		.eq("id", input.conversationId)
		.maybeSingle();

	const limit = normalizeMessageLimit(input.limit);
	const fetchLimit = limit + 1;
	let query = messageReadClient(admin)
		.from("messages")
		.select(MESSAGE_THREAD_COLUMNS)
		.eq("workspace_id", resolvedWorkspaceId)
		.eq("conversation_id", input.conversationId);

	if (input.updatedAfter) {
		// BORD-513 prerequisite: status mutations don't change created_at, so
		// the (created_at, id) keyset can't see them. We page by updated_at
		// instead and tiebreak on id. Returned in (updated_at, id) ASC so the
		// caller can advance its watermark from the last row.
		query = query
			.or(
				`updated_at.gt.${input.updatedAfter.updatedAt},and(updated_at.eq.${input.updatedAfter.updatedAt},id.gt.${input.updatedAfter.id})`,
			)
			.order("updated_at", { ascending: true })
			.order("id", { ascending: true })
			.limit(fetchLimit);
	} else if (input.after) {
		query = query
			.or(
				`created_at.gt.${input.after.createdAt},and(created_at.eq.${input.after.createdAt},id.gt.${input.after.id})`,
			)
			.order("created_at", { ascending: true })
			.order("id", { ascending: true })
			.limit(fetchLimit);
	} else {
		if (input.before) {
			query = query.or(
				`created_at.lt.${input.before.createdAt},and(created_at.eq.${input.before.createdAt},id.lt.${input.before.id})`,
			);
		}
		query = query
			.order("created_at", { ascending: false })
			.order("id", { ascending: false })
			.limit(fetchLimit);
	}

	// The existence check and the messages read run together (one round trip;
	// INBOX_PARALLEL_HYDRATE=0 runs them in this order): the messages read is
	// itself scoped to the caller's workspace (workspace_id + conversation_id),
	// so it cannot see another workspace's rows. A missing conversation returns
	// null before anything else is read; its (empty) messages result is dropped.
	const [conversationResult, messageResult] = await runIndependentLoads([
		() => conversationCheck,
		() => query,
	]);
	if (conversationResult.error) {
		throw new Error(
			`get conversation for message sync: ${conversationResult.error.message}`,
		);
	}
	if (!conversationResult.data) {
		return null;
	}
	const rows = expectData(
		messageResult.data,
		messageResult.error,
		"list conversation messages",
	) as MessageThreadRow[];
	const needsTemplates = rows.some(
		(row) => row.direction === "outbound" && row.send_mode === "template",
	);
	const [flowEventResponses, templates] = await runIndependentLoads([
		() =>
			fetchFlowEventResponsesForMessageRows(admin, resolvedWorkspaceId, rows),
		() =>
			needsTemplates
				? fetchHydrationTemplatesForWorkspace(admin, resolvedWorkspaceId)
				: Promise.resolve(undefined),
	]);
	const isForwardPage = Boolean(input.after || input.updatedAfter);
	const hasMore = rows.length > limit;
	const hasMoreBefore = isForwardPage ? false : hasMore;
	const hasMoreAfter = isForwardPage ? hasMore : false;
	const pageRows = rows.slice(0, limit);
	const ascendingRows =
		input.after || input.updatedAfter
			? pageRows
			: sortMessageRowsAscending(pageRows);
	const latestRow = ascendingRows.at(-1);
	const latestUpdatedRow = input.updatedAfter
		? ascendingRows.at(-1)
		: ascendingRows.reduce<(typeof ascendingRows)[number] | undefined>(
				(acc, row) => {
					if (!acc) return row;
					const cmp = (row.updated_at ?? row.created_at).localeCompare(
						acc.updated_at ?? acc.created_at,
					);
					if (cmp > 0) return row;
					if (cmp === 0 && row.id.localeCompare(acc.id) > 0) return row;
					return acc;
				},
				undefined,
			);

	return {
		messages: ascendingRows.map((row) =>
			mapMessageRow(row, flowEventResponses, templates),
		),
		pageInfo: {
			hasMoreBefore,
			hasMoreAfter,
			latestWatermark: latestRow
				? { createdAt: latestRow.created_at, id: latestRow.id }
				: null,
			latestUpdatedWatermark: latestUpdatedRow
				? {
						updatedAt:
							latestUpdatedRow.updated_at ?? latestUpdatedRow.created_at,
						id: latestUpdatedRow.id,
					}
				: null,
		},
	};
};

export type ConversationMessagesOffsetPage = {
	/** Oldest first, mapped like the conversation thread (mapMessageRow). */
	readonly messages: Message[];
	/** Every message in the conversation, not just this page. */
	readonly total: number;
};

/**
 * Offset page of a conversation's messages, oldest first, plus the exact
 * message count (`GET /api/v1/messages`). Reads only the page and a head
 * count. It used to hydrate the whole conversation and slice its messages
 * in memory. That read is capped at PostgREST max_rows (1000), so `total`
 * stopped at 1000 and later messages could not be reached.
 */
export const listConversationMessagesByOffsetFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly limit?: number;
		readonly offset?: number;
	},
): Promise<ConversationMessagesOffsetPage | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId: input.workspaceId },
	);
	// As in listConversationMessagesFromSupabase: a conversation outside the
	// caller's workspace must not trigger a messages read.
	const conversationResult = await admin
		.from("conversations")
		.select("id")
		.eq("workspace_id", resolvedWorkspaceId)
		.eq("id", input.conversationId)
		.maybeSingle();
	if (conversationResult.error) {
		throw new Error(
			`get conversation for message page: ${conversationResult.error.message}`,
		);
	}
	if (!conversationResult.data) {
		return null;
	}

	const limit = normalizeMessageLimit(input.limit);
	const offset = Number.isFinite(input.offset)
		? Math.max(0, Math.trunc(input.offset ?? 0))
		: 0;
	const [pageResult, countResult] = await Promise.all([
		messageReadClient(admin)
			.from("messages")
			.select(MESSAGE_THREAD_COLUMNS)
			.eq("workspace_id", resolvedWorkspaceId)
			.eq("conversation_id", input.conversationId)
			.order("created_at", { ascending: true })
			.order("id", { ascending: true })
			.range(offset, offset + limit - 1),
		admin
			.from("messages")
			.select("id", { count: "exact", head: true })
			.eq("workspace_id", resolvedWorkspaceId)
			.eq("conversation_id", input.conversationId),
	]);
	const rows = expectData(
		pageResult.data,
		pageResult.error,
		"list conversation messages page",
	) as MessageThreadRow[];
	if (countResult.error) {
		throw new Error(
			`count conversation messages: ${countResult.error.message}`,
		);
	}
	const needsTemplates = rows.some(
		(row) => row.direction === "outbound" && row.send_mode === "template",
	);
	const [flowEventResponses, templates] = await runIndependentLoads([
		() =>
			fetchFlowEventResponsesForMessageRows(admin, resolvedWorkspaceId, rows),
		() =>
			needsTemplates
				? fetchHydrationTemplatesForWorkspace(admin, resolvedWorkspaceId)
				: Promise.resolve(undefined),
	]);

	return {
		messages: rows.map((row) =>
			mapMessageRow(row, flowEventResponses, templates),
		),
		total: countResult.count ?? offset + rows.length,
	};
};

const hydrateConversationRow = async (
	admin: SupabaseClient<Database>,
	conversation: Row<"conversations">,
): Promise<Conversation> => {
	// All these fetches are independent — run them in parallel to cut
	// hydrateConversationRow from ~4 sequential round-trips to 1. BORD-1097:
	// the attribution row joins the same wave (INBOX_PARALLEL_HYDRATE=0 keeps
	// it after the wave, as before).
	const parallelHydrate = isInboxParallelHydrateEnabled();
	const [
		assigneesByConversation,
		contactsById,
		templates,
		messageResult,
		labelsByConversation,
		activeReviewsByConversation,
		pendingGbAgentDraftsByConversation,
		activeFlagsByConversation,
		clientContextsByConversation,
		travelContextsByContact,
		contactContextRowsByContact,
		channelsById,
		parallelAttributionEnrichmentRow,
		replyTriageByConversation,
	] = await Promise.all([
		fetchAssigneesForConversationRows(admin, conversation.workspace_id, [
			conversation,
		]),
		fetchContactsByIds(admin, [conversation.contact_id]),
		fetchHydrationTemplatesForWorkspace(admin, conversation.workspace_id),
		messageReadClient(admin)
			.from("messages")
			.select(MESSAGE_THREAD_COLUMNS)
			.eq("workspace_id", conversation.workspace_id)
			.eq("conversation_id", conversation.id)
			.order("created_at", { ascending: true }),
		fetchConversationLabelsByConversationIds(admin, conversation.workspace_id, [
			conversation.id,
		]),
		fetchActiveReviewRequestsByConversationIds(
			admin,
			conversation.workspace_id,
			[conversation.id],
		),
		fetchPendingGbAgentDraftsByConversationIds(
			admin,
			conversation.workspace_id,
			[conversation.id],
		),
		fetchActiveConversationFlags(admin, conversation.workspace_id, [
			conversation.id,
		]),
		fetchClientContextsForConversationRows(admin, conversation.workspace_id, [
			conversation,
		]),
		// Selected-conversation hydration only — travel context (family, child
		// ages, prices) must never reach the list/envelope path or the inbox cache.
		fetchTravelContextsByContactIds(admin, conversation.workspace_id, [
			conversation.contact_id,
		]),
		// Selected-conversation hydration only — custom contact attributes can be
		// workspace-specific sensitive context and must not reach list/envelope
		// responses or the inbox cache.
		fetchContactContextRowsByContactIds(admin, conversation.workspace_id, [
			conversation.contact_id,
		]),
		fetchConversationChannelsByIds(admin, conversation.workspace_id, [
			conversation.channel_id,
		]),
		parallelHydrate
			? fetchAttributionEnrichmentForConversation(
					admin,
					conversation.workspace_id,
					conversation.id,
				)
			: Promise.resolve(undefined),
		fetchReplyTriageByConversation(admin, conversation.workspace_id, [
			conversation.id,
		]),
	]);

	const assignees = assigneesByConversation.get(conversation.id) ?? [];
	const assignee = assignees[0];
	const messageRows = expectData(
		messageResult.data,
		messageResult.error,
		"get messages for conversation",
	) as MessageThreadRow[];

	// BORD-405 / status-only referral conversion hardening: the single-thread
	// hydrator must not depend on message-local referral fields. Meta may only
	// expose referral_conversion through later status webhooks; fetch the durable
	// attribution row directly so mark-read/direct refresh keeps the orange card
	// sticky even when messages[].referral was absent.
	const messageDerivedAttribution =
		readCtwaAttributionFromMessages(messageRows);
	const attributionEnrichmentRow = parallelHydrate
		? parallelAttributionEnrichmentRow
		: await fetchAttributionEnrichmentForConversation(
				admin,
				conversation.workspace_id,
				conversation.id,
			);

	const flowEventResponses = await fetchFlowEventResponsesForMessageRows(
		admin,
		conversation.workspace_id,
		messageRows,
	);

	const contact = contactsById.get(conversation.contact_id);
	if (!contact) {
		throw new Error(
			`conversation ${conversation.id} references missing contact ${conversation.contact_id}`,
		);
	}
	const tags = buildConversationTagsFromLabels(
		conversation.id,
		labelsByConversation.get(conversation.id) ?? [],
	);

	const actionColumns = readConversationActionColumns(conversation);
	const channel = mapConversationChannelSummary(
		channelsById.get(conversation.channel_id),
		conversation.channel_id,
	);

	// Merge UDB travel context into clientContext for the selected conversation.
	// If a campaign client-context row exists, attach travel to it (preserving
	// practice links). Otherwise synthesize a travio clientContext carrying only
	// the travel snapshot so the bio card and draft injection still get it.
	const campaignClientContext =
		clientContextsByConversation.get(conversation.id) ?? null;
	const travelSnapshot = travelContextsByContact.get(conversation.contact_id);
	let clientContext = campaignClientContext;
	if (travelSnapshot) {
		clientContext = campaignClientContext
			? { ...campaignClientContext, travel: travelSnapshot.travel }
			: {
					provider: "travio",
					contactId: conversation.contact_id,
					practices: [],
					source: "udb_travel_context",
					snapshotAt: travelSnapshot.snapshotAt,
					travel: travelSnapshot.travel,
				};
	}

	return {
		id: conversation.id,
		contact,
		channel,
		subject: conversation.subject,
		assignmentStatus: assignees.length > 0 ? "assigned" : "unassigned",
		status: mapConversationStatus(conversation, channel.provider),
		assignee,
		assignees,
		queue: conversation.queue,
		unreadCount: conversation.unread_count,
		lastMessageAt: conversation.last_message_at,
		...withInboxSortAt(conversation),
		campaign: actionColumns.campaignId
			? { id: actionColumns.campaignId, name: "Campaign" }
			: null,
		review: mapConversationReviewState(
			activeReviewsByConversation.get(conversation.id),
		),
		gbAgentDraft:
			pendingGbAgentDraftsByConversation.get(conversation.id) ?? null,
		activeFlags: (activeFlagsByConversation.get(conversation.id) ?? []).map(
			(flag) => ({
				id: flag.id,
				ruleId: flag.ruleId,
				matchText: flag.matchText,
				color: flag.color,
				behavior: flag.behavior,
				activatedAt: flag.activatedAt,
			}),
		),
		replyTriage: toConversationReplyTriage(
			replyTriageByConversation.get(conversation.id),
		),
		clientContext: clientContext ?? null,
		contactContextRows:
			contactContextRowsByContact.get(conversation.contact_id) ?? null,
		isGroup: isGroupConversationRow(conversation),
		group: mapGroupConversationSummary(conversation),
		serviceWindowClosesAt: resolveServiceWindowClosesAt(conversation),
		serviceWindowState: conversation.service_window_state,
		draftError: undefined,
		tags,
		notes: [],
		quickActions: buildQuickActions(conversation, templates, channel.provider),
		messages: messageRows.map((row) =>
			mapMessageRow(row, flowEventResponses, templates),
		),
		pinnedAt: actionColumns.pinnedAt,
		mutedUntil: actionColumns.mutedUntil,
		robotPausedUntil: actionColumns.robotPausedUntil,
		closedAt: actionColumns.closedAt,
		archivedAt: actionColumns.archivedAt,
		attribution: mergeEnrichedAttribution(
			messageDerivedAttribution,
			attributionEnrichmentRow,
		),
	};
};

/**
 * BORD-405 BORD-1224 fix: fetch the first-touch (origin) CTWA attribution row
 * for a single conversation. Used by hydrateConversationRow so that the
 * post-mark-read (and any other single-conversation refresh) keeps the orange
 * CTWA info card in sync with the listConversations payload — both now pin to
 * the earliest ad; subsequent ads render as inline boxes in the thread.
 */
const fetchAttributionEnrichmentForConversation = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
): Promise<AttributionEnrichmentRow | undefined> => {
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const result = await (admin as any)
		.from("conversation_attributions")
		.select(ATTRIBUTION_ENRICHMENT_COLUMNS)
		.eq("workspace_id", workspaceId)
		.eq("conversation_id", conversationId)
		// Ascending + limit(1): pin to the earliest (origin) ad, matching the
		// list path. Subsequent ads surface as inline boxes in the thread.
		.order("first_seen_at", { ascending: true })
		.limit(1)
		.maybeSingle();
	if (result.error) {
		// Mirror the listConversations 'we only annotate, never fail' policy
		// but leave a breadcrumb so a future RLS / column regression doesn't
		// silently re-introduce the disappearing-card bug.
		console.warn(
			`[ctwa-attribution] fetchAttributionEnrichmentForConversation conv=${conversationId}: ${result.error.message ?? "unknown error"}`,
		);
		return undefined;
	}
	if (!result.data) return undefined;
	return result.data as AttributionEnrichmentRow;
};

export const markConversationReadInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const updateResult = await admin
		.from("conversations")
		.update({ unread_count: 0 })
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.select("*")
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(`mark conversation read: ${updateResult.error.message}`);
	}

	const conversation = updateResult.data;
	if (!conversation) {
		return null;
	}

	return hydrateConversationRow(admin, conversation);
};

/**
 * BORD-1097 (API-04): the selected-conversation detail read that also marks
 * it read, with ONE hydration. Replaces getConversationById followed by
 * markConversationRead (two full hydrations) on the detail route. The result
 * is unchanged: the hydrated row, after the update when it was unread.
 */
export const getConversationByIdMarkingReadInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();
	if (conversationResult.error) {
		throw new Error(
			`get conversation by id: ${conversationResult.error.message}`,
		);
	}
	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}
	if (conversation.unread_count === 0) {
		return hydrateConversationRow(admin, conversation);
	}

	const updateResult = await admin
		.from("conversations")
		.update({ unread_count: 0 })
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.select("*")
		.maybeSingle();
	if (updateResult.error) {
		throw new Error(`mark conversation read: ${updateResult.error.message}`);
	}
	if (!updateResult.data) {
		return null;
	}
	return hydrateConversationRow(admin, updateResult.data);
};

/**
 * BORD-1097: write-only mark-read for callers that discard the hydrated
 * conversation (the send route's best-effort reconciliation).
 */
export const clearConversationUnreadInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	workspaceId: string,
): Promise<void> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const updateResult = await admin
		.from("conversations")
		.update({ unread_count: 0 })
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId);
	if (updateResult.error) {
		throw new Error(`mark conversation read: ${updateResult.error.message}`);
	}
};

export const markConversationUnreadInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	// Set unread_count to 1 — enough to trigger the green dot and top-sort.
	// The real count will be recalculated on the next inbound webhook.
	const updateResult = await admin
		.from("conversations")
		.update({ unread_count: 1 })
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.select("*")
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(`mark conversation unread: ${updateResult.error.message}`);
	}

	const conversation = updateResult.data;
	if (!conversation) {
		return null;
	}

	return hydrateConversationRow(admin, conversation);
};

export const getConversationByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	// Direct single-row lookup - avoids the full-table scan that
	// listConversationsFromSupabase performs, which fetches every conversation
	// in the workspace just to find one by id.
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (conversationResult.error) {
		throw new Error(
			`get conversation by id: ${conversationResult.error.message}`,
		);
	}

	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}

	return hydrateConversationRow(admin, conversation);
};

/**
 * The inbox envelope refresh (`?ids=…&envelopeOnly=1`): list-shaped rows for
 * the requested ids, with the same one-message preview as the conversation
 * list. One `.in("id")` read plus one batch hydration for all ids, instead of
 * one full hydrateConversationRow per id (13 loads each, including the whole
 * thread with payload, of which the route kept only the last message; past
 * max_rows=1000 that "last" message was the 1000th, not the newest).
 *
 * `markReadId` (when it is one of the ids) is cleared with
 * clearConversationUnreadInSupabase, alongside the read, and its row comes
 * back with unread_count 0. Rows outside the workspace are skipped.
 * Results follow the order of `conversationIds`. No clientContext or
 * contactContextRows: those belong to the selected-conversation detail read.
 */
export const listConversationEnvelopesByIdsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
	options: { readonly markReadId?: string | null } = {},
): Promise<Conversation[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const ids = [...new Set(conversationIds.filter(Boolean))];
	if (ids.length === 0) {
		return [];
	}
	const markReadId = options.markReadId?.trim();
	const clearsUnread = Boolean(markReadId && ids.includes(markReadId));
	// The mark-read write and the read run together (INBOX_PARALLEL_HYDRATE=0:
	// write first); the cleared row is returned with unread_count 0, which is
	// what the write stored (it changes nothing else the envelope maps). A
	// failed write fails the request.
	const [, conversationResult] = await runIndependentLoads([
		() =>
			clearsUnread && markReadId
				? clearConversationUnreadInSupabase(
						admin,
						markReadId,
						resolvedWorkspaceId,
					)
				: Promise.resolve(),
		() =>
			admin
				.from("conversations")
				.select("*")
				.eq("workspace_id", resolvedWorkspaceId)
				.in("id", ids),
	]);
	const rowsById = new Map(
		expectData(
			conversationResult.data,
			conversationResult.error,
			"list conversation envelopes",
		).map((row) => [row.id, row]),
	);
	const orderedRows = ids
		.map((id) => rowsById.get(id))
		.filter((row): row is Row<"conversations"> => row !== undefined)
		.map((row) =>
			clearsUnread && row.id === markReadId ? { ...row, unread_count: 0 } : row,
		);
	if (orderedRows.length === 0) {
		return [];
	}
	return hydrateConversationRows(admin, resolvedWorkspaceId, orderedRows);
};

export const startConversationForContactInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
	channelId?: string,
): Promise<{ mode: "created" | "existing"; conversation: Conversation }> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const contactResult = await admin
		.from("contacts")
		.select("id")
		.eq("id", contactId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();
	if (contactResult.error) {
		throw new Error(
			`start conversation contact: ${contactResult.error.message}`,
		);
	}
	if (!contactResult.data) {
		throw new Error("contact_not_found");
	}

	const resolvedChannel = await resolveWorkspaceChannel(admin, {
		workspaceId: resolvedWorkspaceId,
		channelId,
	});
	if (!resolvedChannel) {
		throw new Error("channel_not_found");
	}

	// NOTE: The check-then-insert below is intentionally non-atomic. Multiple
	// conversations per contact are a supported product model (e.g. re-opening
	// an old thread), so a unique(workspace_id, contact_id) constraint would be
	// incorrect. A simultaneous double-click by two operators is the only race
	// window; if it fires, both operators land in separate (valid) conversations
	// and can close the duplicate via the inbox list. A DB transaction or
	// advisory lock would be over-engineering for this operator-UI path.
	const existingResult = await admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.eq("contact_id", contactId)
		.eq("channel_id", resolvedChannel.id)
		.order("last_message_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (existingResult.error) {
		throw new Error(
			`start conversation existing: ${existingResult.error.message}`,
		);
	}
	if (existingResult.data) {
		return {
			mode: "existing",
			conversation: await hydrateConversationRow(admin, existingResult.data),
		};
	}

	const now = new Date().toISOString();
	const insertResult = await admin
		.from("conversations")
		.insert({
			workspace_id: resolvedWorkspaceId,
			channel_id: resolvedChannel.id,
			contact_id: contactId,
			subject: "",
			queue: "general",
			status: "open",
			unread_count: 0,
			tags: [],
			service_window_state: "template_only",
			service_window_closes_at: null,
			last_message_at: now,
			metadata: { initiated_by: "operator" },
		})
		.select("*")
		.single();

	const conversation = expectData(
		insertResult.data,
		insertResult.error,
		"start conversation insert",
	);

	return {
		mode: "created",
		conversation: await hydrateConversationRow(admin, conversation),
	};
};

// getInboxSummaryFromSupabase sums unread_count over the rows that have any
// (PostgREST has no aggregates here): one integer column per row, in pages of
// max_rows (1000).
const INBOX_SUMMARY_UNREAD_PAGE_SIZE = 1000;
const INBOX_SUMMARY_UNREAD_MAX_PAGES = 100;

const sumListedUnreadMessages = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<number> => {
	let total = 0;
	for (let page = 0; page < INBOX_SUMMARY_UNREAD_MAX_PAGES; page += 1) {
		const from = page * INBOX_SUMMARY_UNREAD_PAGE_SIZE;
		const result = await admin
			.from("conversations")
			.select("id, unread_count")
			.eq("workspace_id", workspaceId)
			.is("archived_at", null)
			.gt("unread_count", 0)
			.order("id", { ascending: true })
			.range(from, from + INBOX_SUMMARY_UNREAD_PAGE_SIZE - 1);
		const rows = expectData(result.data, result.error, "sum unread messages");
		for (const row of rows) {
			total += row.unread_count ?? 0;
		}
		if (rows.length < INBOX_SUMMARY_UNREAD_PAGE_SIZE) {
			break;
		}
	}
	return total;
};

/**
 * Inbox counts for ONE workspace, from head counts: no conversation is
 * hydrated. Conversation counts cover the workspace's listed (not archived)
 * conversations, all of them (not the latest 50), in the buckets of
 * mapConversationStatus: a WhatsApp conversation whose service window has
 * closed is neither open nor pending (it needs a template); website-widget
 * conversations never are. templateOnlyConversations counts
 * service_window_state = template_only, as before.
 */
export const getInboxSummaryFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<{
	totalConversations: number;
	openConversations: number;
	pendingConversations: number;
	templateOnlyConversations: number;
	resolvedConversations: number;
	unreadMessages: number;
	contactCount: number;
	templateCount: number;
	activeCampaignCount: number;
}> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const now = new Date().toISOString();
	// biome-ignore lint/suspicious/noExplicitAny: countRows passes the generic PostgREST builder.
	type CountQuery = any;
	const inWorkspace = (query: CountQuery) =>
		query.eq("workspace_id", resolvedWorkspaceId);
	const countListedConversations = (
		filter: (query: CountQuery) => CountQuery = (query) => query,
	) =>
		countRows(admin, "conversations", (query) =>
			filter(inWorkspace(query).is("archived_at", null)),
		);
	// isServiceWindowOpen as a filter (an explicit closes_at decides, otherwise
	// the stored state), plus the workspace's website-widget channels.
	const windowOpenFilter = Promise.resolve(
		admin
			.from("channels")
			.select("id")
			.eq("workspace_id", resolvedWorkspaceId)
			.eq("provider", "website_widget"),
	).then((result) => {
		const widgetChannelIds = expectData(
			result.data,
			result.error,
			"inbox summary channels",
		).map((channel) => channel.id);
		return [
			`service_window_closes_at.gt.${now}`,
			"and(service_window_closes_at.is.null,service_window_state.eq.open)",
			...(widgetChannelIds.length > 0
				? [`channel_id.in.(${widgetChannelIds.join(",")})`]
				: []),
		].join(",");
	});
	const [
		totalConversations,
		openConversations,
		pendingConversations,
		templateOnlyConversations,
		resolvedConversations,
		unreadMessages,
		contactCount,
		templateCount,
		activeCampaignCount,
	] = await Promise.all([
		countListedConversations(),
		windowOpenFilter.then((windowOpen) =>
			countListedConversations((query) =>
				query.eq("status", "open").or(windowOpen),
			),
		),
		windowOpenFilter.then((windowOpen) =>
			countListedConversations((query) =>
				query.eq("status", "waiting").or(windowOpen),
			),
		),
		countListedConversations((query) =>
			query.eq("service_window_state", "template_only"),
		),
		countListedConversations((query) =>
			query.in("status", ["resolved", "archived"]),
		),
		sumListedUnreadMessages(admin, resolvedWorkspaceId),
		countRows(admin, "contacts", inWorkspace),
		countRows(admin, "templates", inWorkspace),
		countRows(admin, "campaigns", (query) =>
			inWorkspace(query).eq("status", "running"),
		),
	]);

	return {
		totalConversations,
		openConversations,
		pendingConversations,
		templateOnlyConversations,
		resolvedConversations,
		unreadMessages,
		contactCount,
		templateCount,
		activeCampaignCount,
	};
};
