import type {
	AccountAlert,
	AuditLogEntry,
	BillingSettings,
	Campaign,
	ChannelSettingsSummary,
	Contact,
	Conversation,
	CustomerDataSettings,
	GbAgentAccessDecision,
	GbAgentWorkspaceSettings,
	GbAgentWorkspaceSettingsUpdate,
	IntegrationInstall,
	Journey,
	Message,
	OperationsSnapshot,
	OperatorAccessState,
	OutboxJob,
	RuntimeStatus,
	SettingsOverview,
	Tag,
	Template,
	WebhookDelivery,
	WorkspaceAccessSettings,
	WorkspaceContext,
	WorkspaceMemberRole,
} from "@repo/domain";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { keys, resolveSupabasePublicKey } from "../keys";
import type { Database, Json, RecordWebhookEventInput } from "../types";
import {
	type DueCampaignRow,
	getDueScheduledCampaigns as getDueScheduledCampaignsRaw,
	markCampaignFailed as markCampaignFailedRaw,
	markCampaignProcessing as markCampaignProcessingRaw,
} from "./adapters/campaign-scheduler";
import { settleDrainingCampaignsInSupabase } from "./adapters/campaign-settlement";
import type {
	ConversationCursor,
	ListConversationsOptions,
} from "./adapters/conversations";
import { isGroupConversationRow } from "./adapters/conversations";
import type { InboundWebhookActionType } from "./adapters/inbound-webhooks";
import {
	importWorkspaceMetaPhoneNumber,
	listWorkspaceMetaPhoneNumbers,
} from "./adapters/meta-phone-numbers";
import type { VerifiedPhoneOwnership } from "./adapters/phone-number-routing-claim";
import type { TemplateVersionPerformanceRollupOptions } from "./adapters/template-version-performance";
import {
	listActiveWorkspacesOwningWabasInSupabase,
	lookupPinnedPhoneRoutingInSupabase,
	lookupWorkspaceByPhoneNumberIdInSupabase,
	lookupWorkspaceByWabaIdInSupabase,
	type PinnedPhoneRouting,
	type WabaOwnersLookup,
	type WebhookWorkspaceLookup,
} from "./adapters/webhook-routing";

// Provider-agnostic inbound call ingestion (admin-taking; thin createAdminClient wrap below)
export type {
	CallDirection,
	IngestInboundCallInput,
	IngestInboundCallResult,
} from "./adapters/call-ingest";
export type { ConversationCursor } from "./adapters/conversations";
export type { InboxFlagColor, InboxFlagRule } from "./adapters/inbox-flags";
export type {
	ConversationReplyTriageRow,
	ConversationReplyTriageWrite,
	ReplyTriageCandidate,
	ReplyTriageContextMessage,
	ReplyTriageSettings,
	ReplyTriageSettingsResult,
} from "./adapters/reply-triage";
export {
	isMissingReplyTriageTable,
	isValidReplyTriageModelId,
	listEnabledReplyTriageSettings,
	loadReplyTriageContext,
	REPLY_TRIAGE_DEFAULT_MODEL,
	REPLY_TRIAGE_MAX_CONTEXT_MESSAGES,
	recordReplyTriageOutcome,
	saveConversationReplyTriage,
} from "./adapters/reply-triage";

import {
	type IngestInboundCallInput,
	type IngestInboundCallResult,
	ingestInboundCall as ingestInboundCallRaw,
	resolveUsableCallerPhone,
} from "./adapters/call-ingest";

export { resolveUsableCallerPhone };

import {
	createInboxFlagRule as createInboxFlagRuleRaw,
	deleteInboxFlagRule as deleteInboxFlagRuleRaw,
	type InboxFlagColor,
	type InboxFlagRule,
	listInboxFlagRules as listInboxFlagRulesRaw,
	updateInboxFlagRule as updateInboxFlagRuleRaw,
} from "./adapters/inbox-flags";
import {
	getReplyTriageSettings as getReplyTriageSettingsRaw,
	listReplyTriageCandidates as listReplyTriageCandidatesRaw,
	type ReplyTriageCandidate as ReplyTriageCandidateRaw,
	type ReplyTriageSettings,
	type ReplyTriageSettingsResult,
	saveReplyTriageSettings as saveReplyTriageSettingsRaw,
} from "./adapters/reply-triage";
import { resolveEffectiveProviderApiVersion } from "./adapters/shared";
import {
	sendTransactionalTemplateInSupabase,
	type TransactionalTemplateSendInput,
	type TransactionalTemplateSendResult,
} from "./adapters/transactional-template-sends";
import {
	appendWebsiteWidgetVisitorMessageInSupabase,
	createWebsiteWidgetSessionInSupabase,
	listWebsiteWidgetMessagesInSupabase,
	readWebsiteWidgetSessionByTokenInSupabase,
	updateWebsiteWidgetVisitorIdentityInSupabase,
	type WebsiteWidgetIdentityResult,
	type WebsiteWidgetInboundMessage,
	type WebsiteWidgetSessionContext,
	type WebsiteWidgetSessionEnvelope,
	type WebsiteWidgetTranscriptMessage,
	type WebsiteWidgetVerifiedIdentity,
} from "./adapters/website-widget-public";
import {
	getWhatsappFlowByIdInSupabase,
	listWhatsappFlowsInSupabase,
	type RecordWhatsappFlowEventInput,
	type ResolveWhatsappFlowForSendInput,
	recordWhatsappFlowEventInSupabase,
	resolveWhatsappFlowForSendInSupabase,
	type UpsertWhatsappFlowInput,
	upsertWhatsappFlowInSupabase,
	validateWhatsappFlowInSupabase,
} from "./adapters/whatsapp-flows";
import { createAdminClient } from "./admin-client";
import type { TemplatePerformanceRow } from "./supabase-adapter";
import {
	acceptWorkspaceInviteByToken,
	appendOutboundMessageInSupabase,
	type ContactDataExport,
	type ContactInput,
	type ContactPatch,
	claimNextOutboxJobFromSupabase,
	claimNextRealtimeOutboxJobFromSupabase,
	clearConversationUnreadInSupabase,
	completeOutboxJobInSupabase,
	createApiKeyInSupabase,
	createCampaignInSupabase,
	createContactInSupabase,
	createDraftOutboundMessageInSupabase,
	createDraftWorkflowDefinitionInSupabase,
	createInboundWebhookConfigInSupabase,
	createTemplateInSupabase,
	createWebsiteWidgetChannel,
	createWorkspaceChannel,
	createWorkspaceInSupabase,
	createWorkspaceInviteInSupabase,
	deactivateWorkspaceChannel,
	deleteApiKeyFromSupabase,
	deleteContactInSupabase,
	deleteInboundWebhookConfigFromSupabase,
	dispatchCampaignInSupabase,
	eraseContactDataFromSupabase,
	executeOutboxJobInSupabase,
	exportContactDataFromSupabase,
	failOutboxJobInSupabase,
	fetchTemplateComponentsForWorkspace,
	fetchTemplateMenuForWorkspace,
	getCampaignByIdFromSupabase,
	getConsentStateInSupabase,
	getConversationByIdFromSupabase,
	getConversationByIdMarkingReadInSupabase,
	getInboxSummaryFromSupabase,
	getOperationsSnapshotFromSupabase,
	getOutboxBacklogSnapshotFromSupabase,
	getRuntimeStatusFromSupabase,
	getSettingsOverviewFromSupabase,
	getTemplateVersionPerformanceRollupsFromSupabase,
	getUsageStatsFromSupabase,
	getUserWorkspacesFromSupabase,
	getWebhookEventByIdFromSupabase,
	getWebsiteWidgetChannelBySlug,
	getWorkspaceAccessSettingsFromSupabase,
	getWorkspaceContextFromSupabase,
	getWorkspaceInviteByToken,
	ingestMetaWebhookInSupabase,
	type ListConversationMessagesInput,
	launchCampaignInSupabase,
	listAccountAlertsFromSupabase,
	listApiKeysFromSupabase,
	listAuditLogsFromSupabase,
	listCampaignsFromSupabase,
	listConsentHistoryInSupabase,
	listContactIdsFromSupabase,
	listContactsFromSupabase,
	listConversationEnvelopesByIdsFromSupabase,
	listConversationMessagesByOffsetFromSupabase,
	listConversationMessagesFromSupabase,
	listConversationsByLabelsFromSupabase,
	listConversationsFromSupabase,
	listConversationsKeyset as listConversationsKeysetFromSupabase,
	listInboundWebhookConfigsFromSupabase,
	listInboundWebhookRunsFromSupabase,
	listJourneysFromSupabase,
	listOutboxJobsFromSupabase,
	listTagsFromSupabase,
	listTemplatesFromSupabase,
	listWebhookDeliveriesFromSupabase,
	listWebhookRejectionsFromSupabase,
	listWebsiteWidgetChannels,
	listWhatsappProviderAccounts,
	listWorkflowDefinitionsFromSupabase,
	listWorkspaceChannels,
	listWorkspaceMembersInSupabase,
	markConversationReadInSupabase,
	markConversationUnreadInSupabase,
	materializeCampaignRecipientsInSupabase,
	patchBillingSettingsInSupabase,
	pauseCampaignInSupabase,
	previewCampaignMaterializationInSupabase,
	processInboundWebhookInSupabase,
	queueOutboxJobInSupabase,
	rateLimitOutboxJobInSupabase,
	recordConsentEventInSupabase,
	recordConsentOverrideInSupabase,
	recordWebhookDeliveryInSupabase,
	recordWebhookEventInSupabase,
	removeWorkspaceMemberFromSupabase,
	replayWebhookDeliveryInSupabase,
	replayWebhookEventInSupabase,
	resendWorkspaceInviteInSupabase,
	resolveCallerWorkspaceFromSupabase,
	resolveOperatorAccessInSupabase,
	resolveWorkspaceSecretInSupabase,
	revokeApiKeyInSupabase,
	revokeWorkspaceInviteInSupabase,
	scheduleCampaignInSupabase,
	setDefaultWorkspaceChannel,
	setWebsiteWidgetChannelEnabled,
	startConversationForContactInSupabase,
	syncContactInSupabase,
	syncTemplatesFromMetaInSupabase,
	tagContactsInSupabase,
	type UsageStats,
	updateBillingSettingsInSupabase,
	updateCampaignSettingsInSupabase,
	updateChannelSettingsInSupabase,
	updateContactInSupabase,
	updateCustomerDataSettingsInSupabase,
	updateDeveloperIntegrationsInSupabase,
	updateInboundWebhookConfigInSupabase,
	updateTemplateOrganizationInSupabase,
	updateWebsiteWidgetChannel,
	updateWorkspaceChannel,
	updateWorkspaceMemberRoleInSupabase,
	updateWorkspaceProfileInSupabase,
	upsertWorkspaceSecretsInSupabase,
	validateApiKeyInSupabase,
	validateWorkspaceSecretsInSupabase,
} from "./supabase-adapter";

// BORD-90: Audience segmentation
export {
	buildSegmentQuery,
	getSegmentContactCount,
	previewSegment,
} from "./adapters/segment-builder";
// BORD-206: Segment preview adapter (audience preview count + contacts)
export {
	getSegmentPreview,
	getSegmentPreviewContacts,
	getSegmentPreviewCount,
	type PreviewContact,
} from "./adapters/segment-preview";
export type {
	ConsentEventRecord,
	ConsentEventSource,
	ConsentEventType,
	ConsentOverrideResult,
	ConsentStateValue,
	ContactDataExport,
	ContactInput,
	ContactPatch,
	UsageStats,
} from "./supabase-adapter";

// BORD-130: Bulk contact operations
import {
	type BulkContactsExport,
	bulkAddToSegmentInSupabase,
	bulkDeleteContactsInSupabase,
	bulkExportContactsInSupabase,
	bulkTagContactsInSupabase,
} from "./adapters/bulk-contacts";

export const bulkTagContacts = async (
	workspaceId: string,
	contactIds: readonly string[],
	tagIds: readonly string[],
	action: "add" | "remove",
): Promise<{ contactsAffected: number }> => {
	return bulkTagContactsInSupabase(
		createAdminClient(),
		workspaceId,
		contactIds,
		tagIds,
		action,
	);
};

export const bulkAddToSegment = async (
	workspaceId: string,
	contactIds: readonly string[],
	segmentId: string,
): Promise<{ contactsAdded: number }> => {
	return bulkAddToSegmentInSupabase(
		createAdminClient(),
		workspaceId,
		contactIds,
		segmentId,
	);
};

export const bulkDeleteContacts = async (
	workspaceId: string,
	contactIds: readonly string[],
): Promise<{ contactsDeleted: number }> => {
	return bulkDeleteContactsInSupabase(
		createAdminClient(),
		workspaceId,
		contactIds,
	);
};

export const bulkExportContacts = async (
	workspaceId: string,
	contactIds?: readonly string[],
): Promise<BulkContactsExport> => {
	return bulkExportContactsInSupabase(
		createAdminClient(),
		workspaceId,
		contactIds,
	);
};

// BORD-88: Campaign delivery analytics
import {
	getCampaignComparison as getCampaignComparisonRaw,
	getCampaignDeliveryAnalytics as getCampaignDeliveryAnalyticsRaw,
} from "./adapters/campaign-analytics";

export type {
	CampaignComparisonRow,
	CampaignDeliveryAnalytics,
	CampaignDeliverySummary,
	DeliveryTimeBucket,
	ErrorBreakdownEntry,
} from "./adapters/campaign-analytics";

import type { CampaignComparisonSortKey } from "./adapters/campaign-comparison";
// BORD-133: Campaign comparison dashboard
import {
	getCampaignComparison as getCampaignComparisonV2Raw,
	getCampaignTimeSeries as getCampaignTimeSeriesRaw,
} from "./adapters/campaign-comparison";
import { getCtwaAttributionBySource as getCtwaAttributionBySourceRaw } from "./adapters/ctwa-attribution";
import {
	getMetaUsageByCampaign as getMetaUsageByCampaignRaw,
	getMetaUsageOverview as getMetaUsageOverviewRaw,
} from "./adapters/observability-meta-usage";

export type {
	CampaignComparisonRow as CampaignComparisonRowV2,
	CampaignComparisonSortKey,
	CampaignTimeSeriesPoint,
} from "./adapters/campaign-comparison";
export type { CtwaAttributionRow } from "./adapters/ctwa-attribution";
export type {
	MetaUsageCampaignRow,
	MetaUsageOverview,
	MetaUsageWindow,
} from "./adapters/observability-meta-usage";

// BORD-134: Conversation routing — manual assign, reassign, unassign
import {
	assignConversation as assignConversationRaw,
	autoAssignConversationIfUnassigned as autoAssignConversationIfUnassignedRaw,
	getOperatorWorkload as getOperatorWorkloadRaw,
	getWorkspaceOperators as getWorkspaceOperatorsRaw,
	type OperatorWithLoad,
	removeConversationAssignee as removeConversationAssigneeRaw,
	unassignConversation as unassignConversationRaw,
} from "./adapters/conversation-routing";
import {
	type GbAgentBulkRetryCounts,
	type GbAgentRetryRedTarget,
	type RegenerateRunResult,
	runGbAgentBulkRetryInSupabase,
} from "./adapters/gb-agent-retry";
import {
	getGbAgentAccessDecisionFromSupabase,
	getGbAgentWorkspaceSettingsFromSupabase,
	updateGbAgentWorkspaceSettingsInSupabase,
} from "./adapters/gb-agent-settings";
import {
	DEFAULT_USER_INBOX_PREFERENCES,
	getUserSettingsProfileFromSupabase,
	normalizeUserSettingsPreferences,
	resetUserInboxPreferencesInSupabase,
	type UserSettingsProfile,
	updateUserSettingsProfileInSupabase,
} from "./adapters/user-settings";
import { broadcastEvent } from "./broadcast";
import {
	CAMPAIGN_UPDATED,
	CONTACT_UPDATED,
	CONVERSATION_UPDATED,
	MESSAGE_RECEIVED,
	MESSAGE_STATUS_UPDATED,
	TEMPLATE_UPDATED,
} from "./broadcast-events";
import {
	emitInboundMessageReceived,
	emitMessageSent,
	emitMessageStatusUpdated,
} from "./messaging-events";
import type {
	ConsentEventRecord,
	ConsentOverrideResult,
	ConsentStateValue,
} from "./supabase-adapter";

export type { OperatorWithLoad, UserSettingsProfile };

export const getGbAgentWorkspaceSettings = async (
	workspaceId: string,
): Promise<GbAgentWorkspaceSettings> =>
	getGbAgentWorkspaceSettingsFromSupabase(createAdminClient(), workspaceId);

export const updateGbAgentWorkspaceSettings = async (
	input: GbAgentWorkspaceSettingsUpdate,
): Promise<GbAgentWorkspaceSettings> =>
	updateGbAgentWorkspaceSettingsInSupabase(createAdminClient(), input);

export const getGbAgentAccessDecision = async (input: {
	workspaceId: string;
	userId: string;
	mode: unknown;
}): Promise<GbAgentAccessDecision> =>
	getGbAgentAccessDecisionFromSupabase(createAdminClient(), input);

// Part C: workspace-wide bulk "Retry failed GBCA responses". RED regeneration
// is injected via `regenerateRun` because buildPayload / getConversationById /
// the connector endpoint live in the app layer; AMBER accept is handled inside
// the adapter through the DB-owned accept RPC.
export const runGbAgentBulkRetry = async (input: {
	workspaceId: string;
	limit?: number;
	regenerateRun: (
		target: GbAgentRetryRedTarget,
	) => Promise<RegenerateRunResult>;
	authorLabel?: string;
}): Promise<GbAgentBulkRetryCounts> =>
	runGbAgentBulkRetryInSupabase(createAdminClient(), input);

export const getUserSettingsProfile = async (input: {
	workspaceId: string;
	userId: string;
	email?: string | null;
}): Promise<UserSettingsProfile> =>
	getUserSettingsProfileFromSupabase(createAdminClient(), input);

export const updateUserSettingsProfile = async (input: {
	workspaceId: string;
	userId: string;
	email?: string | null;
	firstName: string;
	lastName: string;
	avatarUrl: string | null;
	locale: string;
	preferences: ReturnType<typeof normalizeUserSettingsPreferences>;
}): Promise<UserSettingsProfile> =>
	updateUserSettingsProfileInSupabase(createAdminClient(), input);

export const resetUserInboxPreferences = async (input: {
	workspaceId: string;
	userId: string;
	email?: string | null;
}): Promise<UserSettingsProfile> =>
	resetUserInboxPreferencesInSupabase(createAdminClient(), input);

export { DEFAULT_USER_INBOX_PREFERENCES, normalizeUserSettingsPreferences };

export const assignConversationToOperator = async (
	workspaceId: string,
	conversationId: string,
	operatorId: string,
): Promise<void> => {
	return assignConversationRaw(createAdminClient(), {
		workspaceId,
		conversationId,
		operatorId,
	});
};

/**
 * Auto-assigns a conversation to the given operator only when it currently has
 * no assignee.  Race-safe: the underlying UPDATE is scoped with
 * WHERE assignee_user_id IS NULL so concurrent replies from two operators are
 * resolved at the DB level — the first writer wins.
 *
 * Fires a CONVERSATION_UPDATED broadcast when an assignment is made so the
 * inbox sidebar updates in real time.
 *
 * Returns true if the assignment was made, false if already assigned.
 */
export const autoAssignConversationOnReply = async (
	workspaceId: string,
	conversationId: string,
	operatorId: string,
): Promise<boolean> => {
	const assigned = await autoAssignConversationIfUnassignedRaw(
		createAdminClient(),
		{ workspaceId, conversationId, operatorId },
	);
	if (assigned) {
		void broadcastEvent(workspaceId, CONVERSATION_UPDATED, {
			conversationId,
			action: "assigned",
		});
	}
	return assigned;
};

export const unassignConversationFromOperator = async (
	workspaceId: string,
	conversationId: string,
): Promise<void> => {
	return unassignConversationRaw(createAdminClient(), {
		workspaceId,
		conversationId,
	});
};

export const removeConversationAssigneeFromOperator = async (
	workspaceId: string,
	conversationId: string,
	operatorId: string,
): Promise<void> => {
	return removeConversationAssigneeRaw(createAdminClient(), {
		workspaceId,
		conversationId,
		operatorId,
	});
};

export const listWorkspaceOperators = async (
	workspaceId: string,
): Promise<OperatorWithLoad[]> => {
	return getWorkspaceOperatorsRaw(createAdminClient(), workspaceId);
};

export const getOperatorCurrentWorkload = async (
	workspaceId: string,
	operatorId: string,
): Promise<number> => {
	return getOperatorWorkloadRaw(createAdminClient(), {
		workspaceId,
		operatorId,
	});
};

// BORD-135: Conversation labels — custom tags for organization
import {
	addLabelToConversation as addLabelToConversationRaw,
	type ConversationLabel,
	createLabel as createLabelRaw,
	deleteLabel as deleteLabelRaw,
	getConversationLabels as getConversationLabelsRaw,
	getOrCreateConversationLabel as getOrCreateConversationLabelRaw,
	getWorkspaceLabels as getWorkspaceLabelsRaw,
	removeLabelFromConversation as removeLabelFromConversationRaw,
} from "./adapters/conversation-labels";

export type { ConversationLabel };

export const listWorkspaceLabels = async (
	workspaceId: string,
): Promise<ConversationLabel[]> => {
	return getWorkspaceLabelsRaw(createAdminClient(), workspaceId);
};

export const createWorkspaceLabel = async (
	workspaceId: string,
	name: string,
	color: string,
): Promise<ConversationLabel> => {
	return createLabelRaw(createAdminClient(), workspaceId, name, color);
};

export const deleteWorkspaceLabel = async (
	workspaceId: string,
	labelId: string,
): Promise<void> => {
	return deleteLabelRaw(createAdminClient(), workspaceId, labelId);
};

export const getOrCreateWorkspaceLabel = async (
	workspaceId: string,
	name: string,
	color: string,
): Promise<ConversationLabel> => {
	return getOrCreateConversationLabelRaw(
		createAdminClient(),
		workspaceId,
		name,
		color,
	);
};

export const addLabelToConversationInWorkspace = async (
	workspaceId: string,
	conversationId: string,
	labelId: string,
): Promise<void> => {
	return addLabelToConversationRaw(
		createAdminClient(),
		workspaceId,
		conversationId,
		labelId,
	);
};

export const removeLabelFromConversationInWorkspace = async (
	workspaceId: string,
	conversationId: string,
	labelId: string,
): Promise<void> => {
	return removeLabelFromConversationRaw(
		createAdminClient(),
		workspaceId,
		conversationId,
		labelId,
	);
};

export const getConversationLabelsInWorkspace = async (
	workspaceId: string,
	conversationId: string,
): Promise<ConversationLabel[]> => {
	return getConversationLabelsRaw(
		createAdminClient(),
		workspaceId,
		conversationId,
	);
};

export { createAdminClient };

export const createAnonClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabasePublicKey(env),
	);
};

const detectRuntimeEnvironment = (): RuntimeStatus["environment"] => {
	if (process.env.VERCEL_ENV === "production") {
		return "production";
	}

	if (process.env.VERCEL_ENV === "preview") {
		return "preview";
	}

	const railwayEnvironment =
		process.env.RAILWAY_ENVIRONMENT_NAME?.toLowerCase() ?? "";

	if (railwayEnvironment.includes("prod")) {
		return "production";
	}

	if (
		railwayEnvironment.includes("preview") ||
		railwayEnvironment.includes("staging")
	) {
		return "preview";
	}

	return process.env.NODE_ENV === "production" ? "production" : "development";
};

const resolveBuildVersion = () =>
	process.env.BUILD_VERSION ??
	process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ??
	process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ??
	process.env.GITHUB_SHA?.slice(0, 12) ??
	process.env.npm_package_version ??
	"unknown";

export const listContacts = async (
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Contact[]> => {
	return listContactsFromSupabase(
		createAdminClient(),
		limit,
		offset,
		workspaceId,
	) as Promise<Contact[]>;
};

export const listContactsFiltered = async (options: {
	workspaceId: string;
	limit?: number;
	offset?: number;
	tagFilter?: string[];
	search?: string;
}): Promise<{ contacts: Contact[]; totalCount: number }> => {
	const result = await listContactsFromSupabase(createAdminClient(), options);
	return result as { contacts: Contact[]; totalCount: number };
};

export const listContactIds = async (options: {
	workspaceId: string;
	tagFilter?: string[];
}): Promise<string[]> => {
	return listContactIdsFromSupabase(createAdminClient(), options);
};

export const listTags = async (workspaceId: string): Promise<Tag[]> =>
	listTagsFromSupabase(createAdminClient(), workspaceId);

export const listTemplates = async (
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Template[]> =>
	listTemplatesFromSupabase(createAdminClient(), limit, offset, workspaceId);

// BORD-PERF (BORD-995): slim template menu for the inbox SSR — same shape as
// listTemplates but WITHOUT the heavy `components` jsonb (fetched on demand by
// the template dialog via getTemplateComponents). Halves the inbox RSC payload.
export const listTemplateMenu = async (
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Template[]> =>
	fetchTemplateMenuForWorkspace(
		createAdminClient(),
		workspaceId,
		limit,
		offset,
	);

export const getTemplateComponents = async (
	templateId: string,
	workspaceId: string,
): Promise<readonly Record<string, unknown>[]> =>
	fetchTemplateComponentsForWorkspace(
		createAdminClient(),
		workspaceId,
		templateId,
	);

export const getTemplateVersionPerformanceRollups = async (
	workspaceId: string,
	options: TemplateVersionPerformanceRollupOptions = {},
): Promise<TemplatePerformanceRow[]> =>
	getTemplateVersionPerformanceRollupsFromSupabase(
		createAdminClient(),
		workspaceId,
		options,
	);

export const updateTemplateOrganization = async (
	workspaceId: string,
	templates: readonly {
		readonly id: string;
		readonly prettyName?: string | null;
		readonly workspaceDisplayOrder?: number | null;
		readonly workspaceHidden?: boolean;
	}[],
): Promise<Template[]> =>
	updateTemplateOrganizationInSupabase(
		createAdminClient(),
		workspaceId,
		templates,
	);

export const listCampaigns = async (workspaceId: string): Promise<Campaign[]> =>
	listCampaignsFromSupabase(createAdminClient(), workspaceId);

export const getCampaignById = async (
	campaignId: string,
	workspaceId: string,
): Promise<Campaign | null> =>
	getCampaignByIdFromSupabase(createAdminClient(), campaignId, workspaceId);

export const createCampaign = async (input: {
	readonly workspaceId: string;
	readonly channelId?: string;
	readonly name: string;
	readonly templateId?: string | null;
	readonly audience?: string;
	readonly sendStartAt?: string | null;
	readonly metadata?: Record<string, unknown>;
}): Promise<Campaign> => {
	const admin = createAdminClient();
	const workspaceId = input.workspaceId;

	let channelId = input.channelId;
	if (!channelId) {
		const channel = await admin
			.from("channels")
			.select("id")
			.eq("workspace_id", workspaceId)
			.eq("provider", "meta_whatsapp_cloud")
			.order("created_at", { ascending: true })
			.limit(1)
			.maybeSingle();
		if (channel.error)
			throw new Error(
				`createCampaign: resolve channel: ${channel.error.message}`,
			);
		if (!channel.data)
			throw new Error(
				`createCampaign: no channel found for workspace ${workspaceId}`,
			);
		channelId = channel.data.id;
	}

	const campaign = await createCampaignInSupabase(admin, {
		workspaceId,
		channelId,
		name: input.name,
		templateId: input.templateId,
		audience: input.audience,
		sendStartAt: input.sendStartAt,
		metadata: input.metadata,
	});
	void broadcastEvent(workspaceId, CAMPAIGN_UPDATED, {
		campaignId: campaign.id,
		action: "created",
	});
	return campaign;
};

export const updateCampaignSettings = async (input: {
	readonly workspaceId: string;
	readonly campaignId: string;
	readonly autoArchiveAfterHours?: number | null;
	readonly responderAutomation?: Campaign["metadata"] extends infer M
		? M extends { responderAutomation?: infer R }
			? R | null
			: never
		: never;
	readonly buttonReplyAutomation?: Campaign["metadata"] extends infer M
		? M extends { buttonReplyAutomation?: infer R }
			? R | null
			: never
		: never;
}): Promise<Campaign> => {
	const admin = createAdminClient();
	const campaign = await updateCampaignSettingsInSupabase(admin, input);
	void broadcastEvent(input.workspaceId, CAMPAIGN_UPDATED, {
		campaignId: campaign.id,
		action: "updated",
	});
	return campaign;
};

export const launchCampaign = async (
	campaignId: string,
	workspaceId: string,
	options?: {
		readonly expectedQueuedRecipientCount?: number;
		readonly source?: "operator" | "system";
	},
): Promise<Campaign> => {
	const campaign = await launchCampaignInSupabase(
		createAdminClient(),
		campaignId,
		workspaceId,
		options,
	);
	void broadcastEvent(workspaceId, CAMPAIGN_UPDATED, {
		campaignId,
		action: "launched",
	});
	return campaign;
};

export const pauseCampaign = async (
	campaignId: string,
	workspaceId: string,
): Promise<Campaign> => {
	const campaign = await pauseCampaignInSupabase(
		createAdminClient(),
		campaignId,
		workspaceId,
	);
	void broadcastEvent(workspaceId, CAMPAIGN_UPDATED, {
		campaignId,
		action: "paused",
	});
	return campaign;
};

/** BORD-88: Schedule a campaign for future delivery. */
export const scheduleCampaign = async (
	campaignId: string,
	workspaceId: string,
	sendAt: string,
): Promise<Campaign> => {
	const campaign = await scheduleCampaignInSupabase(
		createAdminClient(),
		campaignId,
		workspaceId,
		sendAt,
	);
	void broadcastEvent(workspaceId, CAMPAIGN_UPDATED, {
		campaignId,
		action: "scheduled",
	});
	return campaign;
};

/** BORD-88: Get delivery analytics for a single campaign. */
export const getCampaignDeliveryAnalytics = async (
	workspaceId: string,
	campaignId: string,
) =>
	getCampaignDeliveryAnalyticsRaw(createAdminClient(), workspaceId, campaignId);

/** BORD-88: Compare delivery metrics across campaigns. */
export const getCampaignComparison = async (
	workspaceId: string,
	campaignIds?: readonly string[],
) => getCampaignComparisonRaw(createAdminClient(), workspaceId, campaignIds);

/** BORD-133: Enhanced campaign comparison with reply metrics, 30-day default, and sorting. */
export const getCampaignComparisonV2 = async (
	workspaceId: string,
	campaignIds?: readonly string[],
	sortBy?: CampaignComparisonSortKey,
) =>
	getCampaignComparisonV2Raw(
		createAdminClient(),
		workspaceId,
		campaignIds,
		sortBy,
	);

/** BORD-133: Daily metrics for a single campaign over its lifetime. */
export const getCampaignTimeSeries = async (
	workspaceId: string,
	campaignId: string,
) => getCampaignTimeSeriesRaw(createAdminClient(), workspaceId, campaignId);

export const previewCampaignMaterialization = async (
	campaignId: string,
	workspaceId: string,
	options?: { readonly sampleLimit?: number },
) =>
	previewCampaignMaterializationInSupabase(
		createAdminClient(),
		campaignId,
		workspaceId,
		options,
	);

export const materializeCampaignRecipients = async (
	campaignId: string,
	workspaceId: string,
) => {
	const result = await materializeCampaignRecipientsInSupabase(
		createAdminClient(),
		campaignId,
		workspaceId,
	);
	void broadcastEvent(workspaceId, CAMPAIGN_UPDATED, {
		campaignId,
		action: "materialized",
	});
	return result;
};

export const dispatchCampaign = async (
	campaignId: string,
	workspaceId?: string,
): Promise<{
	readonly dispatched: number;
	readonly failed: number;
	readonly skipped: number;
	readonly total: number;
}> => {
	const result = await dispatchCampaignInSupabase(
		createAdminClient(),
		campaignId,
		workspaceId,
	);
	if (workspaceId) {
		void broadcastEvent(workspaceId, CAMPAIGN_UPDATED, {
			campaignId,
			action: "dispatched",
		});
		// BORD-220: Emit message.sent for campaign dispatch
		if (result.dispatched > 0) {
			void emitMessageSent(workspaceId, campaignId);
		}
	}
	return result;
};

export const syncTemplatesFromMeta = async (
	workspaceId: string,
): Promise<{ synced: number; errors: string[] }> => {
	const result = await syncTemplatesFromMetaInSupabase(
		createAdminClient(),
		workspaceId,
	);
	void broadcastEvent(workspaceId, TEMPLATE_UPDATED, { action: "synced" });
	return { synced: result.total, errors: [] };
};

/** BORD-230: Create a draft WhatsApp template in the database. */
export const createTemplate = async (input: {
	readonly workspaceId: string;
	readonly name: string;
	readonly category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
	readonly bodyText: string;
	readonly headerText?: string;
	readonly footerText?: string;
	readonly ctaType?: "none" | "quick_reply" | "url_button" | "phone_button";
	readonly ctaText?: string;
}): Promise<Template> => {
	const template = await createTemplateInSupabase(createAdminClient(), input);
	void broadcastEvent(input.workspaceId, TEMPLATE_UPDATED, {
		templateId: template.id,
		action: "created",
	});
	return template;
};

export const listJourneys = async (workspaceId: string): Promise<Journey[]> =>
	listJourneysFromSupabase(createAdminClient(), workspaceId);

export const listConversations = async (
	limit = 50,
	offset = 0,
	workspaceId: string,
	options?: {
		includeArchived?: boolean;
		archivedOnly?: boolean;
		groupsOnly?: boolean;
		/** Inbox SSR: two-tier inbox_sort_at order when INBOX_SORT_KEY is on. */
		inboxSortOrder?: boolean;
	},
): Promise<Conversation[]> => {
	return listConversationsFromSupabase(
		createAdminClient(),
		limit,
		offset,
		workspaceId,
		options,
	);
};

export const listConversationsFiltered = async (
	limit = 50,
	offset = 0,
	workspaceId: string,
	options: {
		readonly labelIds?: readonly string[];
		readonly labelNames?: readonly string[];
		readonly assigneeIds?: readonly string[];
		readonly includeArchived?: boolean;
		readonly archivedOnly?: boolean;
		readonly groupsOnly?: boolean;
	},
): Promise<Conversation[]> => {
	return listConversationsFromSupabase(
		createAdminClient(),
		limit,
		offset,
		workspaceId,
		options,
	);
};

export const listConversationsByLabels = async (
	limit = 50,
	offset = 0,
	workspaceId: string,
	options: {
		readonly labelIds?: readonly string[];
		readonly labelNames?: readonly string[];
		readonly includeArchived?: boolean;
		readonly archivedOnly?: boolean;
		readonly groupsOnly?: boolean;
	},
): Promise<Conversation[]> => {
	return listConversationsByLabelsFromSupabase(
		createAdminClient(),
		limit,
		offset,
		workspaceId,
		options,
	);
};

export const listConversationsKeyset = async (
	workspaceId: string,
	opts: {
		readonly limit?: number;
		readonly cursor?: ConversationCursor | null;
	} & ListConversationsOptions = {},
): Promise<{
	conversations: Conversation[];
	nextCursor: ConversationCursor | null;
}> => {
	return listConversationsKeysetFromSupabase(
		createAdminClient(),
		workspaceId,
		opts,
	);
};

export const listConversationMessages = async (
	conversationId: string,
	workspaceId: string,
	options: Omit<
		ListConversationMessagesInput,
		"conversationId" | "workspaceId"
	> = {},
) => {
	return listConversationMessagesFromSupabase(createAdminClient(), {
		...options,
		conversationId,
		workspaceId,
	});
};

/**
 * Offset page of a conversation's messages, oldest first, with the exact
 * message count (GET /api/v1/messages). Null when the conversation is not in
 * the workspace.
 */
export const listConversationMessagesByOffset = async (
	conversationId: string,
	workspaceId: string,
	options: { readonly limit?: number; readonly offset?: number } = {},
) => {
	return listConversationMessagesByOffsetFromSupabase(createAdminClient(), {
		...options,
		conversationId,
		workspaceId,
	});
};

export const getRuntimeStatus = async (
	workspaceId: string,
): Promise<RuntimeStatus> => {
	return getRuntimeStatusFromSupabase(
		createAdminClient(),
		resolveBuildVersion(),
		detectRuntimeEnvironment(),
		workspaceId,
	);
};

/**
 * BORD-1097 (API-08): the env-derived part of RuntimeStatus, no database
 * reads. AppShell renders build + environment and the settings layout needs
 * the provider API version, so neither runs getRuntimeStatus' workspace
 * lookup and three count=exact queries (outbox_jobs, webhook_events,
 * campaigns). `providerApiVersion` is the same value getRuntimeStatus returns.
 */
export const getRuntimeIdentity = (): Pick<
	RuntimeStatus,
	"buildVersion" | "environment" | "providerApiVersion"
> => ({
	buildVersion: resolveBuildVersion(),
	environment: detectRuntimeEnvironment(),
	providerApiVersion: resolveEffectiveProviderApiVersion(),
});

export const getWorkspaceContext = async (
	workspaceId: string,
): Promise<WorkspaceContext> => {
	return getWorkspaceContextFromSupabase(createAdminClient(), workspaceId);
};

export const getWorkspaceAccessSettings = async (
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	return getWorkspaceAccessSettingsFromSupabase(
		createAdminClient(),
		workspaceId,
	);
};

export const listWorkspaceMembers = async (
	workspaceId: string,
): Promise<readonly import("@repo/domain").WorkspaceMemberSummary[]> => {
	return listWorkspaceMembersInSupabase(createAdminClient(), workspaceId);
};

export const resolveOperatorWorkspaceAccess = async (input: {
	readonly userId: string;
	readonly email?: string | null;
	readonly emailConfirmed?: boolean;
	readonly existingMembershipOnly?: boolean;
	readonly preferredWorkspaceId?: string | null;
	readonly userMetadata?: Record<string, unknown> | null;
}): Promise<OperatorAccessState> => {
	return resolveOperatorAccessInSupabase(createAdminClient(), input);
};

export const getUserWorkspaces = async (userId: string) => {
	return getUserWorkspacesFromSupabase(createAdminClient(), userId);
};

export const createWorkspace = async (input: {
	readonly name: string;
	readonly slug: string;
	readonly timezone?: string;
	readonly ownerUserId: string;
}) => {
	return createWorkspaceInSupabase(createAdminClient(), input);
};

export const getSettingsOverview = async (
	workspaceId: string,
): Promise<SettingsOverview> => {
	return getSettingsOverviewFromSupabase(createAdminClient(), workspaceId);
};

export const getUsageStats = async (
	workspaceId: string,
): Promise<UsageStats> => {
	return getUsageStatsFromSupabase(createAdminClient(), workspaceId);
};

export const getMetaUsage = async (
	workspaceId: string,
	options?: {
		readonly window?: import("./adapters/observability-meta-usage").MetaUsageWindow;
	},
) => getMetaUsageOverviewRaw(createAdminClient(), workspaceId, options);

export const getMetaUsageCampaigns = async (
	workspaceId: string,
	options?: {
		readonly window?: import("./adapters/observability-meta-usage").MetaUsageWindow;
	},
) => getMetaUsageByCampaignRaw(createAdminClient(), workspaceId, options);

export const getCtwaAttribution = async (
	workspaceId: string,
	sinceDays = 30,
	opts?: import("./adapters/ctwa-attribution").CtwaAttributionQueryOptions,
) =>
	getCtwaAttributionBySourceRaw(
		createAdminClient(),
		workspaceId,
		sinceDays,
		opts,
	);

export const getWorkspaceRole = async (
	userId: string,
	workspaceId: string,
): Promise<
	"admin" | "agent" | "analyst" | "developer" | "owner" | "viewer" | null
> => {
	const result = await createAdminClient()
		.from("workspace_members")
		.select("role")
		.eq("workspace_id", workspaceId)
		.eq("user_id", userId)
		.maybeSingle();

	if (result.error) {
		throw result.error;
	}

	const membership = result.data as {
		readonly role:
			| "admin"
			| "agent"
			| "analyst"
			| "developer"
			| "owner"
			| "viewer";
	} | null;

	return membership?.role ?? null;
};

export const createWorkspaceInvite = async (input: {
	readonly actorUserId: string;
	readonly email: string;
	readonly role: Exclude<WorkspaceMemberRole, "owner">;
	readonly expiresInDays?: number;
	readonly workspaceId: string;
}): Promise<SettingsOverview> => {
	const access = await createWorkspaceInviteInSupabase(
		createAdminClient(),
		input,
		input.workspaceId,
	);
	const overview = await getSettingsOverviewFromSupabase(
		createAdminClient(),
		input.workspaceId,
	);
	return {
		...overview,
		access,
	};
};

export const revokeWorkspaceInvite = async (input: {
	readonly actorUserId: string;
	readonly inviteId: string;
	readonly workspaceId: string;
}): Promise<SettingsOverview> => {
	const access = await revokeWorkspaceInviteInSupabase(
		createAdminClient(),
		input,
		input.workspaceId,
	);
	const overview = await getSettingsOverviewFromSupabase(
		createAdminClient(),
		input.workspaceId,
	);
	return {
		...overview,
		access,
	};
};

export const resendWorkspaceInvite = async (input: {
	readonly actorUserId: string;
	readonly inviteId: string;
	readonly workspaceId: string;
}): Promise<SettingsOverview> => {
	const access = await resendWorkspaceInviteInSupabase(
		createAdminClient(),
		input,
		input.workspaceId,
	);
	const overview = await getSettingsOverviewFromSupabase(
		createAdminClient(),
		input.workspaceId,
	);
	return {
		...overview,
		access,
	};
};

export const getWorkspaceInviteByTokenRaw = async (
	token: string,
): Promise<import("./adapters/members").InviteWithWorkspace | null> => {
	return getWorkspaceInviteByToken(createAdminClient(), token);
};

export const acceptWorkspaceInviteByTokenRaw = async (input: {
	readonly token: string;
	readonly userId: string;
	readonly email: string;
	readonly metadata?: Record<string, unknown> | null;
}): Promise<WorkspaceMemberRole | null> => {
	return acceptWorkspaceInviteByToken(createAdminClient(), input);
};

export const removeWorkspaceMember = async (input: {
	readonly actorUserId: string;
	readonly targetUserId: string;
	readonly workspaceId: string;
}): Promise<SettingsOverview> => {
	const access = await removeWorkspaceMemberFromSupabase(
		createAdminClient(),
		input,
		input.workspaceId,
	);
	const overview = await getSettingsOverviewFromSupabase(
		createAdminClient(),
		input.workspaceId,
	);
	return {
		...overview,
		access,
	};
};

export const updateWorkspaceMemberRole = async (input: {
	readonly actorUserId: string;
	readonly targetUserId: string;
	readonly role: Exclude<WorkspaceMemberRole, "owner">;
	readonly workspaceId: string;
}): Promise<SettingsOverview> => {
	const access = await updateWorkspaceMemberRoleInSupabase(
		createAdminClient(),
		input,
		input.workspaceId,
	);
	const overview = await getSettingsOverviewFromSupabase(
		createAdminClient(),
		input.workspaceId,
	);
	return {
		...overview,
		access,
	};
};

// ─── BORD-275: Invite-by-token + resend ───

export const getInviteByToken = async (
	token: string,
): Promise<import("./adapters/members").InviteWithWorkspace | null> => {
	return getWorkspaceInviteByToken(createAdminClient(), token);
};

export const acceptInviteByToken = async (input: {
	readonly token: string;
	readonly userId: string;
	readonly email: string;
	readonly metadata?: Record<string, unknown> | null;
}): Promise<WorkspaceMemberRole | null> => {
	return acceptWorkspaceInviteByToken(createAdminClient(), input);
};

export const resendWorkspaceInviteInternal = async (input: {
	readonly actorUserId: string;
	readonly inviteId: string;
	readonly workspaceId: string;
}): Promise<SettingsOverview> => {
	const access = await resendWorkspaceInviteInSupabase(
		createAdminClient(),
		input,
		input.workspaceId,
	);
	const overview = await getSettingsOverviewFromSupabase(
		createAdminClient(),
		input.workspaceId,
	);
	return {
		...overview,
		access,
	};
};

export const resolveCallerWorkspace = async (userId: string) =>
	resolveCallerWorkspaceFromSupabase(createAdminClient(), userId);

export const updateWorkspaceProfile = async (input: {
	readonly name: string;
	readonly slug: string;
	readonly locale: string;
	readonly timezone: string;
	readonly workspaceId: string;
}): Promise<SettingsOverview> => {
	return updateWorkspaceProfileInSupabase(createAdminClient(), input);
};

export const updateChannelSettings = async (input: {
	readonly displayName: string;
	readonly isActive: boolean;
	readonly phoneNumberId: string;
	readonly wabaId: string;
	readonly phoneNumberE164?: string;
	readonly workspaceId: string;
	readonly autoReplyMode?: "off" | "draft" | "auto_send";
	readonly autoReplyAgentId?: string | null;
	// BORD-369: MM API settings
	readonly marketingSendMode?: "cloud_api" | "mm_api" | "mm_api_strict";
	readonly mmApiMessageActivitySharing?: boolean;
	/** Set only after the workspace's own token listed the number in the WABA. */
	readonly verifiedPhoneOwnership?: VerifiedPhoneOwnership;
}): Promise<SettingsOverview> => {
	return updateChannelSettingsInSupabase(createAdminClient(), input);
};

export const listChannels = async (
	workspaceId: string,
): Promise<readonly ChannelSettingsSummary[]> =>
	listWorkspaceChannels(createAdminClient(), workspaceId);

export const listWhatsappProviderAccountsForWorkspace = async (
	workspaceId: string,
) => listWhatsappProviderAccounts(createAdminClient(), workspaceId);

export const listMetaPhoneNumbersForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly wabaId?: string;
}) => listWorkspaceMetaPhoneNumbers(createAdminClient(), input);

export const importMetaPhoneNumberForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly phoneNumberId: string;
	readonly wabaId?: string;
	readonly displayName?: string;
	readonly channelType?: "test" | "production";
	readonly isActive?: boolean;
	readonly accessToken?: string;
}) => importWorkspaceMetaPhoneNumber(createAdminClient(), input);

export const createChannel = async (input: {
	readonly workspaceId: string;
	readonly displayName: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
	readonly phoneNumberE164: string;
	readonly channelType?: "test" | "production";
	readonly isActive?: boolean;
	readonly verifiedPhoneOwnership?: VerifiedPhoneOwnership;
}): Promise<ChannelSettingsSummary> =>
	createWorkspaceChannel(createAdminClient(), input);

export const createWebsiteWidgetChannelForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly displayName: string;
	readonly slug: string;
	readonly allowedOrigins?: readonly string[];
	readonly isEnabled?: boolean;
	readonly theme?: Record<string, unknown>;
	readonly settings?: Record<string, unknown>;
	readonly forms?: Record<string, unknown>;
	readonly identityMode?: "off" | "signed_hmac" | "signed_jwt";
	readonly identityRequired?: boolean;
	readonly identityIssuer?: string;
	readonly identityAudience?: string;
	readonly identityTokenTtlSeconds?: number;
}): Promise<ChannelSettingsSummary> =>
	createWebsiteWidgetChannel(createAdminClient(), input);

export const listWebsiteWidgetChannelsForWorkspace = async (
	workspaceId: string,
): Promise<readonly ChannelSettingsSummary[]> =>
	listWebsiteWidgetChannels(createAdminClient(), workspaceId);

export const getWebsiteWidgetChannelBySlugForWorkspace = async (
	workspaceId: string,
	slug: string,
): Promise<ChannelSettingsSummary | null> =>
	getWebsiteWidgetChannelBySlug(createAdminClient(), slug, workspaceId);

export const getWebsiteWidgetChannelPublicBySlug = async (
	slug: string,
): Promise<ChannelSettingsSummary | null> =>
	getWebsiteWidgetChannelBySlug(createAdminClient(), slug);

export const updateWebsiteWidgetChannelForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly displayName?: string;
	readonly slug?: string;
	readonly allowedOrigins?: readonly string[];
	readonly isEnabled?: boolean;
	readonly theme?: Record<string, unknown>;
	readonly settings?: Record<string, unknown>;
	readonly forms?: Record<string, unknown>;
	readonly identityMode?: "off" | "signed_hmac" | "signed_jwt";
	readonly identityRequired?: boolean;
	readonly identityIssuer?: string;
	readonly identityAudience?: string;
	readonly identityTokenTtlSeconds?: number;
}): Promise<ChannelSettingsSummary> =>
	updateWebsiteWidgetChannel(createAdminClient(), input);

export const setWebsiteWidgetEnabledForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly isEnabled: boolean;
}): Promise<ChannelSettingsSummary> =>
	setWebsiteWidgetChannelEnabled(createAdminClient(), input);

export type {
	WebsiteWidgetIdentityResult,
	WebsiteWidgetInboundMessage,
	WebsiteWidgetSessionContext,
	WebsiteWidgetSessionEnvelope,
	WebsiteWidgetTranscriptMessage,
	WebsiteWidgetVerifiedIdentity,
};

export const createWebsiteWidgetSessionForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly externalVisitorId?: string;
	readonly anonymousId?: string;
	readonly displayName?: string;
	readonly email?: string;
	readonly pageUrl?: string;
	readonly referrer?: string;
	readonly origin?: string | null;
	readonly userAgent?: string | null;
	readonly metadata?: Record<string, unknown>;
}): Promise<WebsiteWidgetSessionEnvelope> =>
	createWebsiteWidgetSessionInSupabase(createAdminClient(), input);

export const updateWebsiteWidgetVisitorIdentityForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly sessionId: string;
	readonly sessionToken: string;
	readonly action: "setVisitor" | "setAttributes" | "login" | "logout";
	readonly anonymousId?: string;
	readonly displayName?: string;
	readonly email?: string;
	readonly attributes?: Record<string, unknown>;
	readonly verifiedIdentity?: WebsiteWidgetVerifiedIdentity;
}): Promise<WebsiteWidgetIdentityResult | null> =>
	updateWebsiteWidgetVisitorIdentityInSupabase(createAdminClient(), input);

export const appendWebsiteWidgetVisitorMessageForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly sessionId: string;
	readonly sessionToken: string;
	readonly text: string;
	readonly clientMessageId?: string;
	/** From readWebsiteWidgetSessionByTokenForWorkspace in the same request. */
	readonly session?: WebsiteWidgetSessionContext | null;
}): Promise<WebsiteWidgetInboundMessage | null> =>
	appendWebsiteWidgetVisitorMessageInSupabase(createAdminClient(), input);

export const listWebsiteWidgetMessagesForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly sessionId: string;
	readonly sessionToken: string;
	readonly limit?: number;
	readonly after?: string;
	/** From readWebsiteWidgetSessionByTokenForWorkspace in the same request. */
	readonly session?: WebsiteWidgetSessionContext | null;
}): Promise<WebsiteWidgetTranscriptMessage[] | null> =>
	listWebsiteWidgetMessagesInSupabase(createAdminClient(), input);

export const readWebsiteWidgetSessionByTokenForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly sessionId: string;
	readonly sessionToken: string;
}) => readWebsiteWidgetSessionByTokenInSupabase(createAdminClient(), input);

export const updateChannel = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly displayName?: string;
	readonly phoneNumberId?: string;
	readonly wabaId?: string;
	readonly phoneNumberE164?: string;
	readonly channelType?: "test" | "production";
	readonly isActive?: boolean;
	readonly verifiedPhoneOwnership?: VerifiedPhoneOwnership;
}): Promise<ChannelSettingsSummary> =>
	updateWorkspaceChannel(createAdminClient(), input);

export const deactivateChannel = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
}): Promise<ChannelSettingsSummary> =>
	deactivateWorkspaceChannel(createAdminClient(), input);

export const setDefaultChannel = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
}): Promise<ChannelSettingsSummary> =>
	setDefaultWorkspaceChannel(createAdminClient(), input);

export const updateCustomerDataSettings = async (
	input: CustomerDataSettings & { readonly workspaceId: string },
): Promise<SettingsOverview> => {
	return updateCustomerDataSettingsInSupabase(createAdminClient(), input);
};

export const updateBillingSettings = async (
	input: BillingSettings & { readonly workspaceId: string },
): Promise<SettingsOverview> => {
	return updateBillingSettingsInSupabase(createAdminClient(), input);
};

export const patchBillingSettings = async (input: {
	readonly workspaceId: string;
	readonly billing: Partial<BillingSettings>;
}): Promise<SettingsOverview> => {
	return patchBillingSettingsInSupabase(createAdminClient(), input);
};

export const updateDeveloperIntegrations = async (
	input: readonly IntegrationInstall[],
	workspaceId: string,
): Promise<SettingsOverview> => {
	return updateDeveloperIntegrationsInSupabase(
		createAdminClient(),
		input,
		workspaceId,
	);
};

export const updateWorkspaceSecrets = async (input: {
	readonly actorUserId?: string;
	readonly workspaceId: string;
	readonly secrets: ReadonlyArray<{
		readonly kind:
			| "meta-access-token"
			| "meta-verify-token"
			| "webhook-signing-secret"
			| "openai-api-key"
			| "anthropic-api-key"
			| "openrouter-api-key"
			| "elevenlabs-api-key"
			| "groq-api-key"
			| "gb-agent-tool-surface-token"
			| "wildix-wms-token"
			| "widget-identity-secret";
		readonly value: string;
	}>;
}): Promise<SettingsOverview> => {
	return upsertWorkspaceSecretsInSupabase(createAdminClient(), input);
};

export const validateWorkspaceSecrets = async (
	workspaceId: string,
): Promise<SettingsOverview> => {
	return validateWorkspaceSecretsInSupabase(createAdminClient(), workspaceId);
};

// BORD-849: store + validate the Meta Marketing API credential (admin client wrapper).
export const upsertMetaAdsCredential = async (
	input: import("./adapters/meta-ads-credentials").MetaAdsCredentialInput,
): Promise<
	import("./adapters/meta-ads-credentials").MetaAdsCredentialResult
> => {
	const { upsertMetaAdsCredentialInSupabase } = await import(
		"./adapters/meta-ads-credentials"
	);
	return upsertMetaAdsCredentialInSupabase(createAdminClient(), input);
};

// The saved Marketing API credential state for the settings panel (no token,
// no Meta call).
export const readMetaAdsCredentialState = async (
	workspaceId: string,
): Promise<
	import("./adapters/meta-ads-credentials").MetaAdsCredentialState
> => {
	const { readMetaAdsCredentialStateInSupabase } = await import(
		"./adapters/meta-ads-credentials"
	);
	return readMetaAdsCredentialStateInSupabase(createAdminClient(), workspaceId);
};

// BORD-1001: Twenty CRM settings + dry-run ledger wrappers (no network).
export const getTwentyCrmSettings = async (workspaceId: string) => {
	const { getTwentyCrmSettingsFromSupabase } = await import(
		"./adapters/twenty-crm-settings"
	);
	return getTwentyCrmSettingsFromSupabase(createAdminClient(), {
		workspaceId,
	});
};

export const upsertTwentyCrmSettings = async (
	input: import("./adapters/twenty-crm-settings").UpsertTwentyCrmSettingsInput,
) => {
	const { upsertTwentyCrmSettingsInSupabase } = await import(
		"./adapters/twenty-crm-settings"
	);
	return upsertTwentyCrmSettingsInSupabase(createAdminClient(), input);
};

export const recordTwentyCrmSyncEvent = async (
	input: import("./adapters/twenty-crm-sync").RecordTwentyCrmSyncEventInput,
) => {
	const { recordTwentyCrmSyncEventInSupabase } = await import(
		"./adapters/twenty-crm-sync"
	);
	return recordTwentyCrmSyncEventInSupabase(createAdminClient(), input);
};

export const claimNextTwentyCrmSyncEvent = async (
	input: import("./adapters/twenty-crm-sync").ClaimTwentyCrmSyncEventInput,
) => {
	const { claimNextTwentyCrmSyncEventInSupabase } = await import(
		"./adapters/twenty-crm-sync"
	);
	return claimNextTwentyCrmSyncEventInSupabase(createAdminClient(), input);
};

export const resolveWorkspaceSecret = async (
	kind:
		| "meta-access-token"
		| "meta-verify-token"
		| "webhook-signing-secret"
		| "widget-identity-secret",
	workspaceId: string,
	options: {
		/**
		 * The id was read from a database row (e.g. phone_number_routing),
		 * not taken from the request: the existence check may then run beside
		 * the secret read. Leave unset for request-supplied ids.
		 */
		readonly workspaceIdFromRow?: boolean;
	} = {},
): Promise<string | undefined> => {
	return resolveWorkspaceSecretInSupabase(createAdminClient(), {
		kind,
		workspaceId,
		workspaceIdFromRow: options.workspaceIdFromRow,
		fallbackValue:
			kind === "meta-access-token"
				? keys().WHATSAPP_META_ACCESS_TOKEN
				: kind === "webhook-signing-secret"
					? process.env.WEBHOOK_SIGNATURE_SECRET
					: kind === "meta-verify-token"
						? process.env.META_WEBHOOK_VERIFY_TOKEN
						: undefined,
	});
};

export type {
	PinnedPhoneRouting,
	WabaOwnersLookup,
	WebhookWorkspaceLookup,
} from "./adapters/webhook-routing";
export {
	readWorkspaceSecret,
	resolveWorkspaceByVerifyToken,
} from "./vault-store";

/**
 * BORD-298: Pre-resolve workspace_id from phone_number_id before signature validation.
 *
 * When a Meta webhook arrives without a ?w= query parameter, we need to identify
 * which workspace owns the phone number so we can look up the correct signing secret.
 * This queries phone_number_routing first (O(1)), then falls back to channels (O(1)).
 *
 * BORD-1131: a failed lookup is `{ kind: "error" }`, never `not_found`.
 */
export const lookupWorkspaceByPhoneNumberId = async (
	phoneNumberId: string,
): Promise<WebhookWorkspaceLookup> => {
	try {
		return await lookupWorkspaceByPhoneNumberIdInSupabase(
			createAdminClient(),
			phoneNumberId,
		);
	} catch {
		return { kind: "error" };
	}
};

/** Pinned storage's phone rule for a verified workspace; see webhook-routing. */
export const lookupPinnedPhoneRouting = async (input: {
	readonly workspaceId: string;
	readonly phoneNumberId: string;
}): Promise<PinnedPhoneRouting | { readonly kind: "error" }> => {
	try {
		return await lookupPinnedPhoneRoutingInSupabase(createAdminClient(), input);
	} catch {
		return { kind: "error" };
	}
};

/** Workspaces with an active Meta channel on any of these WABAs; see webhook-routing. */
export const listActiveWorkspacesOwningWabas = async (
	wabaIds: readonly string[],
): Promise<WabaOwnersLookup> => {
	try {
		return await listActiveWorkspacesOwningWabasInSupabase(
			createAdminClient(),
			wabaIds,
		);
	} catch {
		return { kind: "error" };
	}
};

/** BORD-1131: template lifecycle routing by WABA id; see the phone lookup. */
export const lookupWorkspaceByWabaId = async (
	wabaId: string,
): Promise<WebhookWorkspaceLookup> => {
	try {
		return await lookupWorkspaceByWabaIdInSupabase(createAdminClient(), wabaId);
	} catch {
		return { kind: "error" };
	}
};

/**
 * @deprecated BORD-1131: returns `undefined` both when no workspace owns the
 * phone number and when the lookup failed. Never use it to decide whether an
 * untrusted fallback may apply; use `lookupWorkspaceByPhoneNumberId`.
 */
export const resolveWorkspaceByPhoneNumberId = async (
	phoneNumberId: string,
): Promise<string | undefined> => {
	const lookup = await lookupWorkspaceByPhoneNumberId(phoneNumberId);
	return lookup.kind === "found" ? lookup.workspaceId : undefined;
};

/** @deprecated BORD-1131: see `resolveWorkspaceByPhoneNumberId`; use `lookupWorkspaceByWabaId`. */
export const resolveWorkspaceByWabaId = async (
	wabaId: string,
): Promise<string | undefined> => {
	const lookup = await lookupWorkspaceByWabaId(wabaId);
	return lookup.kind === "found" ? lookup.workspaceId : undefined;
};

export const listWebhookDeliveries = async (
	workspaceId: string,
	limit = 25,
): Promise<WebhookDelivery[]> => {
	return listWebhookDeliveriesFromSupabase(
		createAdminClient(),
		limit,
		workspaceId,
	);
};

export const listWebhookEvents = listWebhookDeliveries;

export const listWebhookRejections = async (
	workspaceId: string,
): Promise<WebhookDelivery[]> => {
	return listWebhookRejectionsFromSupabase(createAdminClient(), workspaceId);
};

export const listOutboxJobs = async (
	workspaceId: string,
	limit = 25,
): Promise<OutboxJob[]> => {
	return listOutboxJobsFromSupabase(createAdminClient(), limit, workspaceId);
};

export const listAccountAlerts = async (
	workspaceId: string,
	input?: {
		limit?: number;
		severity?: AccountAlert["severity"];
		status?: AccountAlert["status"];
	},
): Promise<AccountAlert[]> => {
	return listAccountAlertsFromSupabase(createAdminClient(), workspaceId, input);
};

export const getOutboxBacklogSnapshot = async (workspaceId?: string) => {
	return getOutboxBacklogSnapshotFromSupabase(createAdminClient(), {
		workspaceId,
	});
};

export const claimNextOutboxJob = async (
	workspaceId?: string,
	excludeJobTypes?: readonly string[],
	includeJobTypes?: readonly string[],
): Promise<OutboxJob | null> => {
	return claimNextOutboxJobFromSupabase(
		createAdminClient(),
		workspaceId,
		excludeJobTypes,
		includeJobTypes,
	);
};

export const claimNextRealtimeOutboxJob = async (
	workspaceId?: string,
): Promise<OutboxJob | null> => {
	return claimNextRealtimeOutboxJobFromSupabase(
		createAdminClient(),
		workspaceId,
	);
};

export const completeOutboxJob = async (
	jobId: string,
): Promise<OutboxJob | null> => {
	return completeOutboxJobInSupabase(createAdminClient(), jobId);
};

export const failOutboxJob = async (
	jobId: string,
	errorMessage: string,
	scheduledAt?: string,
): Promise<OutboxJob | null> => {
	return failOutboxJobInSupabase(
		createAdminClient(),
		jobId,
		errorMessage,
		scheduledAt,
	);
};

/**
 * BORD-291: Mark a job as rate_limited and set retry_after timestamp.
 * Called when Meta returns error 131056 (per-phone, +1min) or 131042 (+5min).
 */
export const rateLimitOutboxJob = async (
	jobId: string,
	retryAfterIso: string,
): Promise<OutboxJob | null> => {
	return rateLimitOutboxJobInSupabase(
		createAdminClient(),
		jobId,
		retryAfterIso,
	);
};

export const executeOutboxJob = async (
	jobId: string,
): Promise<{
	readonly jobType: string;
	readonly summary: string;
} | null> => {
	return executeOutboxJobInSupabase(createAdminClient(), jobId);
};

export const listAuditLogEntries = async (
	workspaceId: string,
	limit = 25,
): Promise<{ logs: AuditLogEntry[]; total: number }> => {
	return listAuditLogsFromSupabase(createAdminClient(), limit, { workspaceId });
};

export const getOperationsSnapshot = async (
	workspaceId: string,
): Promise<OperationsSnapshot> => {
	return getOperationsSnapshotFromSupabase(createAdminClient(), workspaceId);
};

export const getConversationById = async (
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	return getConversationByIdFromSupabase(
		createAdminClient(),
		conversationId,
		workspaceId,
	);
};

/**
 * Envelope refresh for the inbox (`?ids=…&envelopeOnly=1`): list-shaped rows
 * (one-message preview) for the given ids with one batch hydration; clears
 * `markReadId`'s unread count first when it is one of the ids.
 */
export const listConversationEnvelopesByIds = async (
	workspaceId: string,
	conversationIds: readonly string[],
	options: { readonly markReadId?: string | null } = {},
): Promise<Conversation[]> => {
	return listConversationEnvelopesByIdsFromSupabase(
		createAdminClient(),
		workspaceId,
		conversationIds,
		options,
	);
};

export const markConversationRead = async (
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	return markConversationReadInSupabase(
		createAdminClient(),
		conversationId,
		workspaceId,
	);
};

/**
 * BORD-1097 (API-04): detail read that marks the conversation read with a
 * single hydration (was getConversationById + markConversationRead).
 */
export const getConversationByIdMarkingRead = async (
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	return getConversationByIdMarkingReadInSupabase(
		createAdminClient(),
		conversationId,
		workspaceId,
	);
};

/** BORD-1097: mark read without hydrating (result was discarded anyway). */
export const clearConversationUnread = async (
	conversationId: string,
	workspaceId: string,
): Promise<void> => {
	return clearConversationUnreadInSupabase(
		createAdminClient(),
		conversationId,
		workspaceId,
	);
};

export const markConversationUnread = async (
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	return markConversationUnreadInSupabase(
		createAdminClient(),
		conversationId,
		workspaceId,
	);
};

export const startConversationForContact = async (
	workspaceId: string,
	contactId: string,
	channelId?: string,
): Promise<{ mode: "created" | "existing"; conversation: Conversation }> => {
	return startConversationForContactInSupabase(
		createAdminClient(),
		workspaceId,
		contactId,
		channelId,
	);
};

export interface InboxSummary {
	readonly totalConversations: number;
	readonly openConversations: number;
	readonly pendingConversations: number;
	readonly templateOnlyConversations: number;
	readonly resolvedConversations: number;
	readonly unreadMessages: number;
	readonly contactCount: number;
	readonly templateCount: number;
	readonly activeCampaignCount: number;
}

export const getInboxSummary = async (
	workspaceId: string,
): Promise<InboxSummary> => {
	return getInboxSummaryFromSupabase(createAdminClient(), workspaceId);
};

export interface AppendOutboundMessageInput {
	readonly body: string;
	readonly sendMode: Message["sendMode"] | "reaction";
	readonly clientMessageId?: string;
	readonly reactionTargetMessageId?: string;
	readonly reactionTargetProviderMessageId?: string;
	readonly reactionEmoji?: string;
	// Threaded reply target (see appendOutboundMessageInSupabase).
	readonly replyToMessageId?: string;
	readonly replyToProviderMessageId?: string;
	readonly templateName?: string;
	readonly templateLocale?: string;
	readonly templateComponents?: readonly import("@repo/whatsapp").TemplateComponent[];
	readonly headerImageUrl?: string;
	readonly mediaUrl?: string;
	readonly mediaType?: "image" | "video" | "document" | "audio";
	readonly mediaCaption?: string;
	readonly mediaFilename?: string;
	// Interactive message fields
	readonly interactiveType?: "button" | "list" | "flow";
	readonly interactiveBody?: string;
	readonly interactiveButtons?: readonly {
		readonly id: string;
		readonly title: string;
	}[];
	readonly interactiveListSections?: readonly import("@repo/whatsapp").InteractiveListSection[];
	readonly interactiveListButtonLabel?: string;
	readonly flowId?: string;
	readonly flowToken?: string;
	readonly flowCta?: string;
	readonly flowAction?: "navigate" | "data_exchange";
	readonly flowActionPayload?: Record<string, unknown>;
	/** Operator/agent display name written to author_label. Falls back to "Operator". */
	readonly authorLabel?: string;
	/** auth.users.id of the operator who sent this message. Stored for audit/attribution. */
	readonly createdBy?: string;
	/** Trusted system path: caller already validated template status/category/components. */
	readonly skipOperatorTemplatePickerValidation?: boolean;
}

export interface ContactSyncInput {
	readonly externalReferenceId?: string;
	readonly phoneNumber: string;
	readonly displayName?: string;
	readonly email?: string;
	readonly locale?: string;
	readonly subscriberStatus?: Contact["subscriberStatus"];
}

export const queueOutboxJob = async (input: {
	readonly workspaceId: string;
	readonly jobType: string;
	readonly priority?: number;
	readonly scheduledAt?: string;
	readonly dedupeKey?: string;
	readonly payload?: Json;
	readonly maxAttempts?: number;
	readonly traceId?: string; // BORD-207: correlation ID from webhook ingress
}): Promise<OutboxJob> => {
	return queueOutboxJobInSupabase(
		createAdminClient(),
		input,
		input.workspaceId,
	);
};

export const sendTransactionalTemplate = async (
	input: TransactionalTemplateSendInput,
): Promise<TransactionalTemplateSendResult> =>
	sendTransactionalTemplateInSupabase(createAdminClient(), input);

export const appendOutboundMessage = async (
	conversationId: string,
	input: AppendOutboundMessageInput,
	workspaceId: string,
): Promise<Message | null> => {
	const message = await appendOutboundMessageInSupabase(
		createAdminClient(),
		conversationId,
		input,
		workspaceId,
	);
	// BORD-realtime: emit a "thick" outbound payload so other operators viewing
	// the same conversation can render the message optimistically without
	// waiting for the debounced HTTP refresh (~500-700ms typical). The client's
	// buildMessageFromRealtimeRecord rejects records without `direction`, so
	// the previous minimal payload silently no-op'd on every cross-operator
	// outbound — which is exactly the gap that lets two operators
	// double-answer the same customer.
	//
	// Schema mirrors buildScopedInboundMessagePayload in adapters/webhook.ts:
	// same key names, same camelCase/snake_case parity (client accepts both),
	// just direction="outbound" and an added sendMode/templateName so the
	// composer-vs-template-vs-media bubble renders correctly.
	if (message) {
		void broadcastEvent(workspaceId, MESSAGE_RECEIVED, {
			conversationId,
			messageId: message.id,
			id: message.id,
			direction: "outbound" as const,
			body: message.body,
			createdAt: message.createdAt,
			created_at: message.createdAt,
			authorLabel: message.authorLabel,
			author_label: message.authorLabel,
			status: message.deliveryStatus,
			sendMode: message.sendMode,
			send_mode: message.sendMode,
			templateName: message.templateName,
			template_name: message.templateName,
			providerMessageId: message.providerMessageId,
			provider_message_id: message.providerMessageId,
			clientMessageId:
				message.meta?.clientMessageId ?? message.meta?.client_message_id,
			client_message_id:
				message.meta?.client_message_id ?? message.meta?.clientMessageId,
			sourceDraftId: message.meta?.sourceDraftId,
			source_draft_id: message.meta?.sourceDraftId,
			aiGenerated: message.meta?.aiGenerated,
			ai_generated: message.meta?.aiGenerated,
			mediaType: message.media?.type,
			media_type: message.media?.type,
			mediaUrl: message.media?.url,
			media_url: message.media?.url,
			mediaCaption: message.media?.caption,
			media_caption: message.media?.caption,
			mediaFilename: message.media?.filename,
			media_filename: message.media?.filename,
			reactionTargetProviderMessageId:
				message.meta?.reactionTargetProviderMessageId,
			reactionEmoji: message.meta?.reactionEmoji,
			quotedProviderMessageId: message.meta?.quotedProviderMessageId,
		});
	} else {
		// Preserve historical fall-through: if the DB returned no row (e.g. the
		// conversation was deleted between auth check and insert), still broadcast
		// the conversation-level hint so the inbox list refreshes.
		void broadcastEvent(workspaceId, MESSAGE_RECEIVED, {
			conversationId,
			messageId: null,
		});
	}
	void broadcastEvent(workspaceId, CONVERSATION_UPDATED, { conversationId });
	// BORD-220: Emit message.sent event
	if (message) {
		void emitMessageSent(workspaceId, message.id);
	}
	return message;
};

export interface CreateDraftOutboundMessageInput {
	readonly body: string;
	readonly sendMode?: Message["sendMode"];
	readonly recipientPhone?: string;
}

/**
 * BORD-233: Create a draft outbound message record. The message is stored
 * with status "draft" and no outbox dispatch job is queued. The approval
 * flow (BORD-235) transitions it to "queued" once the user approves.
 */
export const createDraftOutboundMessage = async (
	conversationId: string,
	input: CreateDraftOutboundMessageInput,
	workspaceId: string,
): Promise<Message | null> => {
	const message = await createDraftOutboundMessageInSupabase(
		createAdminClient(),
		conversationId,
		input,
		workspaceId,
	);
	if (message) {
		// BORD-realtime: thick draft payload — same shape as appendOutboundMessage
		// above so client buildMessageFromRealtimeRecord can render the draft
		// bubble immediately for cross-operator visibility. Keep full key parity
		// (including clientMessageId, templateName, providerMessageId) so the
		// client can dedupe an optimistic local entry against the broadcast
		// even on the draft path.
		void broadcastEvent(workspaceId, MESSAGE_RECEIVED, {
			conversationId,
			messageId: message.id,
			id: message.id,
			direction: "outbound" as const,
			body: message.body,
			createdAt: message.createdAt,
			created_at: message.createdAt,
			authorLabel: message.authorLabel,
			author_label: message.authorLabel,
			status: message.deliveryStatus,
			sendMode: message.sendMode,
			send_mode: message.sendMode,
			templateName: message.templateName,
			template_name: message.templateName,
			providerMessageId: message.providerMessageId,
			provider_message_id: message.providerMessageId,
			clientMessageId:
				message.meta?.clientMessageId ?? message.meta?.client_message_id,
			client_message_id:
				message.meta?.client_message_id ?? message.meta?.clientMessageId,
		});
		void broadcastEvent(workspaceId, CONVERSATION_UPDATED, { conversationId });
	}
	return message;
};

export const syncContact = async (
	input: ContactSyncInput,
	workspaceId: string,
): Promise<{
	readonly mode: "created" | "updated";
	readonly contact: Contact;
}> => {
	const result = await syncContactInSupabase(
		createAdminClient(),
		input,
		workspaceId,
	);
	void broadcastEvent(workspaceId, CONTACT_UPDATED, {
		contactId: result.contact.id,
		mode: result.mode,
	});
	return result;
};

export const recordWebhookDelivery = async (input: {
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
}): Promise<WebhookDelivery> => {
	return recordWebhookDeliveryInSupabase(createAdminClient(), input);
};

export const recordWebhookEvent = async (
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
	return recordWebhookEventInSupabase(createAdminClient(), input);
};

export const getWebhookEventById = async (
	webhookId: string,
	workspaceId: string,
): Promise<WebhookDelivery | null> => {
	return getWebhookEventByIdFromSupabase(
		createAdminClient(),
		webhookId,
		workspaceId,
	);
};

export interface IngestMetaWebhookResult {
	readonly accepted: boolean;
	readonly mode: "supabase";
	readonly duplicate: boolean;
	readonly webhookEventId: string;
	readonly processedMessages: number;
	readonly processedStatuses: number;
	readonly processedAccountAlerts: number;
	readonly receivedAt: string;
}

/**
 * Ingest an inbound call event via the admin client. Provider-agnostic:
 * normalizes the caller phone, resolves/creates a workspace contact, and
 * writes an idempotent call_events row. See `adapters/call-ingest`.
 */
export const ingestInboundCallForWorkspace = async (
	input: IngestInboundCallInput,
): Promise<IngestInboundCallResult> => {
	return ingestInboundCallRaw(createAdminClient(), input);
};

export const ingestMetaWebhook = async (
	input: RecordWebhookEventInput,
): Promise<IngestMetaWebhookResult> => {
	const result = await ingestMetaWebhookInSupabase(createAdminClient(), input);
	// Broadcast to the workspace that processed the webhook event.
	// The workspaceId is embedded in the input payload or can be resolved
	// after ingestion. We broadcast a generic signal so subscribers refresh.
	if (input.workspaceId) {
		void broadcastEvent(input.workspaceId, MESSAGE_RECEIVED, {
			source: "webhook",
		});
		void broadcastEvent(input.workspaceId, MESSAGE_STATUS_UPDATED, {
			source: "webhook",
		});
		void broadcastEvent(input.workspaceId, CONVERSATION_UPDATED, {
			source: "webhook",
		});
		// BORD-220: Emit messaging lifecycle events for webhook ingestion
		if (result.processedMessages > 0) {
			void emitInboundMessageReceived(
				input.workspaceId,
				result.webhookEventId,
				result.webhookEventId,
				input.traceId,
			);
		}
		if (result.processedStatuses > 0) {
			void emitMessageStatusUpdated(
				input.workspaceId,
				result.webhookEventId,
				"webhook_status_update",
				input.traceId,
			);
		}
	}
	return result;
};

/**
 * BORD-45: Replay functions now resolve the current workspace and pass it
 * through to the adapter for workspace-scoping validation. The webhook event
 * must belong to the caller's workspace or the replay is rejected.
 */
export const replayWebhookDelivery = async (
	webhookDeliveryId: string,
	workspaceId: string,
): Promise<{
	readonly delivery: WebhookDelivery;
	readonly job: OutboxJob;
} | null> => {
	const admin = createAdminClient();
	return replayWebhookDeliveryInSupabase(admin, webhookDeliveryId, workspaceId);
};

export const replayWebhookEvent = async (
	webhookId: string,
	workspaceId: string,
): Promise<{
	readonly replayedFromId: string;
	readonly webhookEvent: WebhookDelivery;
	readonly outboxJob: OutboxJob;
} | null> => {
	const admin = createAdminClient();
	return replayWebhookEventInSupabase(admin, webhookId, workspaceId);
};

// ---------------------------------------------------------------------------
// API key management
// ---------------------------------------------------------------------------

import type { ApiKey, ApiKeyCreateResult, ApiKeyScope } from "@repo/domain";
import type {
	InboundWebhookConfig,
	InboundWebhookConfigCreateResult,
	InboundWebhookExecutionResult,
	InboundWebhookMapping,
	InboundWebhookRun,
} from "./adapters/inbound-webhooks";
import type {
	WorkflowDefinition,
	WorkflowDefinitionCreateInput,
} from "./adapters/workflows";

export const createApiKey = async (input: {
	readonly workspaceId: string;
	readonly name: string;
	readonly scope: ApiKeyScope;
	readonly createdBy: string;
	readonly expiresAt?: string;
}): Promise<ApiKeyCreateResult> => {
	return createApiKeyInSupabase(createAdminClient(), input);
};

export const listApiKeys = async (workspaceId: string): Promise<ApiKey[]> => {
	return listApiKeysFromSupabase(createAdminClient(), workspaceId);
};

export const revokeApiKey = async (
	keyId: string,
	workspaceId: string,
): Promise<ApiKey> => {
	return revokeApiKeyInSupabase(createAdminClient(), keyId, workspaceId);
};

export const deleteApiKey = async (
	keyId: string,
	workspaceId: string,
): Promise<void> => {
	return deleteApiKeyFromSupabase(createAdminClient(), keyId, workspaceId);
};

export const validateApiKey = async (
	fullKey: string,
): Promise<ApiKey | null> => {
	return validateApiKeyInSupabase(createAdminClient(), fullKey);
};

// ---------------------------------------------------------------------------
// Workflows (BORD-829)
// ---------------------------------------------------------------------------

export const listWorkflowDefinitions = async (input: {
	readonly workspaceId: string;
	readonly limit?: number;
	readonly offset?: number;
}): Promise<WorkflowDefinition[]> => {
	return listWorkflowDefinitionsFromSupabase(createAdminClient(), input);
};

export const createDraftWorkflowDefinition = async (
	input: WorkflowDefinitionCreateInput,
): Promise<WorkflowDefinition> => {
	return createDraftWorkflowDefinitionInSupabase(createAdminClient(), input);
};

// ---------------------------------------------------------------------------
// Inbound webhook trigger management (BORD-535 Wave 3)
// ---------------------------------------------------------------------------

export const createInboundWebhookConfig = async (input: {
	readonly workspaceId: string;
	readonly name: string;
	readonly createdBy: string;
	readonly slug?: string;
	readonly channelId?: string | null;
	readonly templateName?: string | null;
	readonly templateLocale?: string | null;
	readonly mapping?: InboundWebhookMapping;
	readonly allowedTemplateNames?: readonly string[];
	readonly dryRun?: boolean;
	readonly isEnabled?: boolean;
	readonly workflowId?: string | null;
	readonly actionType?: InboundWebhookActionType;
}): Promise<InboundWebhookConfigCreateResult> => {
	return createInboundWebhookConfigInSupabase(createAdminClient(), input);
};

export const listInboundWebhookConfigs = async (
	workspaceId: string,
): Promise<InboundWebhookConfig[]> => {
	return listInboundWebhookConfigsFromSupabase(
		createAdminClient(),
		workspaceId,
	);
};

export const updateInboundWebhookConfig = async (
	configId: string,
	workspaceId: string,
	patch: {
		readonly name?: string;
		readonly isEnabled?: boolean;
		readonly channelId?: string | null;
		readonly templateName?: string | null;
		readonly templateLocale?: string | null;
		readonly mapping?: InboundWebhookMapping;
		readonly allowedTemplateNames?: readonly string[];
		readonly dryRun?: boolean;
		readonly workflowId?: string | null;
		readonly actionType?: InboundWebhookActionType;
	},
): Promise<InboundWebhookConfig> => {
	return updateInboundWebhookConfigInSupabase(
		createAdminClient(),
		configId,
		workspaceId,
		patch,
	);
};

export const deleteInboundWebhookConfig = async (
	configId: string,
	workspaceId: string,
): Promise<void> => {
	return deleteInboundWebhookConfigFromSupabase(
		createAdminClient(),
		configId,
		workspaceId,
	);
};

export const listInboundWebhookRuns = async (input: {
	readonly workspaceId: string;
	readonly configId?: string;
	readonly limit?: number;
}): Promise<InboundWebhookRun[]> => {
	return listInboundWebhookRunsFromSupabase(createAdminClient(), input);
};

export const processInboundWebhook = async (input: {
	readonly slug: string;
	readonly rawBody: string;
	readonly headers: Headers;
	readonly idempotencyKey?: string;
}): Promise<InboundWebhookExecutionResult | null> => {
	return processInboundWebhookInSupabase(createAdminClient(), input);
};

// ---------------------------------------------------------------------------
// GDPR: Contact data export and erasure (BORD-165)
// ---------------------------------------------------------------------------

export const exportContactData = async (
	contactId: string,
	workspaceId: string,
): Promise<ContactDataExport> => {
	return exportContactDataFromSupabase(
		createAdminClient(),
		contactId,
		workspaceId,
	);
};

export const eraseContactData = async (
	contactId: string,
	workspaceId: string,
	requestedBy: string,
): Promise<void> => {
	return eraseContactDataFromSupabase(
		createAdminClient(),
		contactId,
		workspaceId,
		requestedBy,
	);
};

// ---------------------------------------------------------------------------
// Consent ledger (BORD-193)
// ---------------------------------------------------------------------------

export const recordConsentEvent = async (
	input: Parameters<typeof recordConsentEventInSupabase>[1],
): Promise<ConsentEventRecord> => {
	return recordConsentEventInSupabase(createAdminClient(), input);
};

export const getConsentState = async (
	input: Parameters<typeof getConsentStateInSupabase>[1],
): Promise<ConsentStateValue> => {
	return getConsentStateInSupabase(createAdminClient(), input);
};

export const recordConsentOverride = async (
	input: Parameters<typeof recordConsentOverrideInSupabase>[1],
): Promise<ConsentOverrideResult> => {
	return recordConsentOverrideInSupabase(createAdminClient(), input);
};

export const listConsentHistory = async (
	input: Parameters<typeof listConsentHistoryInSupabase>[1],
): Promise<readonly ConsentEventRecord[]> => {
	return listConsentHistoryInSupabase(createAdminClient(), input);
};

// ---------------------------------------------------------------------------
// Contact CRUD (BORD-NEW-1/2/3)
// ---------------------------------------------------------------------------

export const createContact = async (
	workspaceId: string,
	input: ContactInput,
): Promise<Contact> => {
	const contact = await createContactInSupabase(
		createAdminClient(),
		workspaceId,
		input,
	);
	void broadcastEvent(workspaceId, CONTACT_UPDATED, {
		contactId: contact.id,
		action: "created",
	});
	return contact;
};

export const updateContact = async (
	workspaceId: string,
	contactId: string,
	patch: ContactPatch,
): Promise<Contact> => {
	const contact = await updateContactInSupabase(
		createAdminClient(),
		workspaceId,
		contactId,
		patch,
	);
	void broadcastEvent(workspaceId, CONTACT_UPDATED, {
		contactId,
		action: "updated",
	});
	return contact;
};

export const tagContacts = async (
	workspaceId: string,
	contactIds: readonly string[],
	tagIds: readonly string[],
	action: "add" | "remove",
): Promise<{ contactsAffected: number }> => {
	const result = await tagContactsInSupabase(
		createAdminClient(),
		workspaceId,
		contactIds,
		tagIds,
		action,
	);
	void broadcastEvent(workspaceId, CONTACT_UPDATED, {
		contactIds,
		action: "tagged",
	});
	return result;
};

export const deleteContact = async (
	workspaceId: string,
	contactId: string,
): Promise<void> => {
	await deleteContactInSupabase(createAdminClient(), workspaceId, contactId);
	void broadcastEvent(workspaceId, CONTACT_UPDATED, {
		contactId,
		action: "deleted",
	});
};

export type { Database } from "../types";

// ---------------------------------------------------------------------------
// BORD-87: Interactive messages (quick reply buttons & list messages)
// ---------------------------------------------------------------------------

export {
	sendListMessage,
	sendQuickReply,
} from "./adapters/interactive-messages";

// ---------------------------------------------------------------------------
// BORD-86: Rich media messages (image, video, document, audio)
// ---------------------------------------------------------------------------

export {
	sendAudioMessage,
	sendDocumentMessage,
	sendImageMessage,
	sendMediaMessage,
	sendVideoMessage,
} from "./adapters/media-messages";

// ---------------------------------------------------------------------------
// Sample seeding (BORD-268)
// ---------------------------------------------------------------------------

import { insertSampleTemplateInSupabase } from "./samples";

export { SAMPLE_TEMPLATE } from "./samples";

/**
 * Idempotently seed the sample 'order_update' template for a workspace.
 * No-op if the workspace already has one or more templates.
 */
export const insertSampleTemplate = async (
	workspaceId: string,
): Promise<void> => {
	return insertSampleTemplateInSupabase(createAdminClient(), workspaceId);
};

// ---------------------------------------------------------------------------
// BORD-136: Campaign scheduler — cron-based job processing
// ---------------------------------------------------------------------------

export type { DueCampaignRow } from "./adapters/campaign-scheduler";

export const getDueScheduledCampaigns = async (
	workspaceId?: string,
): Promise<readonly DueCampaignRow[]> =>
	getDueScheduledCampaignsRaw(createAdminClient(), workspaceId);

export const markCampaignProcessing = async (
	campaignId: string,
): Promise<boolean> =>
	markCampaignProcessingRaw(createAdminClient(), campaignId);

export const settleDrainingCampaigns = async (): Promise<void> =>
	settleDrainingCampaignsInSupabase(createAdminClient());

export const markCampaignFailed = async (
	campaignId: string,
	errorMessage: string,
	workspaceId: string,
): Promise<void> =>
	markCampaignFailedRaw(
		createAdminClient(),
		campaignId,
		errorMessage,
		workspaceId,
	);

// BORD-138: Saved replies — canned responses for quick insertion
import {
	createSavedReply as createSavedReplyRaw,
	deleteSavedReply as deleteSavedReplyRaw,
	getSavedReplies as getSavedRepliesRaw,
	type SavedReply,
	searchSavedReplies as searchSavedRepliesRaw,
	updateSavedReply as updateSavedReplyRaw,
} from "./adapters/saved-replies";

export type { SavedReply };

export const listSavedReplies = async (
	workspaceId: string,
): Promise<SavedReply[]> => {
	return getSavedRepliesRaw(createAdminClient(), workspaceId);
};

export const createWorkspaceSavedReply = async (
	workspaceId: string,
	name: string,
	body: string,
	shortcut?: string,
	createdBy?: string,
): Promise<SavedReply> => {
	return createSavedReplyRaw(
		createAdminClient(),
		workspaceId,
		name,
		body,
		shortcut,
		createdBy,
	);
};

export const updateWorkspaceSavedReply = async (
	workspaceId: string,
	replyId: string,
	updates: {
		name?: string;
		body?: string;
		shortcut?: string | null;
	},
): Promise<SavedReply> => {
	return updateSavedReplyRaw(
		createAdminClient(),
		workspaceId,
		replyId,
		updates,
	);
};

export const deleteWorkspaceSavedReply = async (
	workspaceId: string,
	replyId: string,
): Promise<void> => {
	return deleteSavedReplyRaw(createAdminClient(), workspaceId, replyId);
};

export const searchWorkspaceSavedReplies = async (
	workspaceId: string,
	query: string,
): Promise<SavedReply[]> => {
	return searchSavedRepliesRaw(createAdminClient(), workspaceId, query);
};

// BORD-139: SLA tracking — first response time targets and breach alerts
import {
	applySLAToConversation as applySLAToConversationRaw,
	createSLAPolicy as createSLAPolicyRaw,
	deleteSLAPolicy as deleteSLAPolicyRaw,
	getBreachedConversations as getBreachedConversationsRaw,
	getSLAMetrics as getSLAMetricsRaw,
	getSLAPolicies as getSLAPoliciesRaw,
	markFirstResponse as markFirstResponseRaw,
	type SLAMetrics,
	type SLAPolicy,
} from "./adapters/sla-tracking";

export type { SLAMetrics, SLAPolicy };

export const listSLAPolicies = async (
	workspaceId: string,
): Promise<SLAPolicy[]> => {
	return getSLAPoliciesRaw(createAdminClient(), workspaceId);
};

export const createWorkspaceSLAPolicy = async (
	workspaceId: string,
	input: {
		name: string;
		first_response_minutes?: number;
		next_response_minutes?: number;
		resolution_hours?: number;
		is_default?: boolean;
	},
): Promise<SLAPolicy> => {
	return createSLAPolicyRaw(createAdminClient(), workspaceId, input);
};

export const deleteWorkspaceSLAPolicy = async (
	workspaceId: string,
	policyId: string,
): Promise<void> => {
	return deleteSLAPolicyRaw(createAdminClient(), workspaceId, policyId);
};

export const applySLAToConversationInWorkspace = async (
	workspaceId: string,
	conversationId: string,
	policyId: string,
): Promise<void> => {
	return applySLAToConversationRaw(
		createAdminClient(),
		workspaceId,
		conversationId,
		policyId,
	);
};

export const markFirstResponseInWorkspace = async (
	workspaceId: string,
	conversationId: string,
): Promise<void> => {
	return markFirstResponseRaw(createAdminClient(), workspaceId, conversationId);
};

export const getBreachedConversationsInWorkspace = async (
	workspaceId: string,
) => {
	return getBreachedConversationsRaw(createAdminClient(), workspaceId);
};

export const getWorkspaceSLAMetrics = async (
	workspaceId: string,
): Promise<SLAMetrics> => {
	return getSLAMetricsRaw(createAdminClient(), workspaceId);
};

// BORD-137: Custom contact fields — convenience wrappers
import {
	type ContactFieldDefinition,
	type ContactFieldType,
	createFieldDefinition as createFieldDefinitionRaw,
	deleteFieldDefinition as deleteFieldDefinitionRaw,
	getContactCustomFields as getContactCustomFieldsRaw,
	getFieldDefinitions as getFieldDefinitionsRaw,
	setContactCustomField as setContactCustomFieldRaw,
	updateFieldDefinition as updateFieldDefinitionRaw,
} from "./adapters/custom-contact-fields";

export type { ContactFieldDefinition, ContactFieldType };

export const listFieldDefinitions = async (
	workspaceId: string,
): Promise<ContactFieldDefinition[]> => {
	return getFieldDefinitionsRaw(createAdminClient(), workspaceId);
};

export const createCustomFieldDefinition = async (
	workspaceId: string,
	def: {
		name: string;
		field_type: ContactFieldType;
		options?: { choices?: string[] };
		is_required?: boolean;
		sort_order?: number;
	},
): Promise<ContactFieldDefinition> => {
	return createFieldDefinitionRaw(createAdminClient(), workspaceId, def);
};

export const updateCustomFieldDefinition = async (
	workspaceId: string,
	fieldId: string,
	updates: {
		name?: string;
		field_type?: ContactFieldType;
		options?: { choices?: string[] };
		is_required?: boolean;
		sort_order?: number;
	},
): Promise<ContactFieldDefinition> => {
	return updateFieldDefinitionRaw(
		createAdminClient(),
		workspaceId,
		fieldId,
		updates,
	);
};

export const deleteCustomFieldDefinition = async (
	workspaceId: string,
	fieldId: string,
): Promise<void> => {
	return deleteFieldDefinitionRaw(createAdminClient(), workspaceId, fieldId);
};

export const setContactField = async (
	workspaceId: string,
	contactId: string,
	fieldName: string,
	value: string | number | null,
): Promise<void> => {
	return setContactCustomFieldRaw(
		createAdminClient(),
		workspaceId,
		contactId,
		fieldName,
		value,
	);
};

export const getContactFields = async (
	workspaceId: string,
	contactId: string,
): Promise<Record<string, unknown>> => {
	return getContactCustomFieldsRaw(createAdminClient(), workspaceId, contactId);
};

// BORD-91: Assignment rules — convenience wrappers
import {
	type AssignmentRule,
	type AssignmentRuleType,
	assignConversation as assignConversationByRuleRaw,
	createAssignmentRule as createAssignmentRuleRaw,
	deleteAssignmentRule as deleteAssignmentRuleRaw,
	getAssignmentRules as getAssignmentRulesRaw,
	type QueueBasedConfig,
	type RoundRobinConfig,
	updateAssignmentRule as updateAssignmentRuleRaw,
} from "./adapters/assignment-engine";

export type {
	AssignmentRule,
	AssignmentRuleType,
	QueueBasedConfig,
	RoundRobinConfig,
};

export const getAssignmentRulesFromSupabase = async (
	workspaceId: string,
): Promise<AssignmentRule[]> => {
	return getAssignmentRulesRaw(createAdminClient(), workspaceId);
};

export const createAssignmentRuleInSupabase = async (input: {
	workspaceId: string;
	name: string;
	type: AssignmentRuleType;
	config: RoundRobinConfig | QueueBasedConfig;
}): Promise<AssignmentRule> => {
	return createAssignmentRuleRaw(createAdminClient(), input);
};

export const updateAssignmentRuleInSupabase = async (input: {
	ruleId: string;
	workspaceId: string;
	name?: string;
	type?: AssignmentRuleType;
	isActive?: boolean;
	config?: RoundRobinConfig | QueueBasedConfig;
}): Promise<AssignmentRule> => {
	return updateAssignmentRuleRaw(createAdminClient(), input);
};

export const deleteAssignmentRuleFromSupabase = async (input: {
	ruleId: string;
	workspaceId: string;
}): Promise<void> => {
	return deleteAssignmentRuleRaw(createAdminClient(), input);
};

export const getInboxFlagRulesFromSupabase = async (
	workspaceId: string,
): Promise<InboxFlagRule[]> =>
	listInboxFlagRulesRaw(createAdminClient(), workspaceId);

export const createInboxFlagRuleInSupabase = async (input: {
	workspaceId: string;
	matchText: string;
	color: InboxFlagColor;
}): Promise<InboxFlagRule> =>
	createInboxFlagRuleRaw(createAdminClient(), input);

export const updateInboxFlagRuleInSupabase = async (input: {
	workspaceId: string;
	ruleId: string;
	matchText?: string;
	color?: InboxFlagColor;
	isActive?: boolean;
}): Promise<InboxFlagRule> =>
	updateInboxFlagRuleRaw(createAdminClient(), input);

export const deleteInboxFlagRuleFromSupabase = async (input: {
	workspaceId: string;
	ruleId: string;
}): Promise<void> => deleteInboxFlagRuleRaw(createAdminClient(), input);

/** Triage candidates for the worker; WhatsApp groups are left out. */
export const listReplyTriageCandidates = (
	admin: ReturnType<typeof createAdminClient>,
	input: {
		readonly workspaceId: string;
		readonly since: string;
		readonly limit: number;
	},
): Promise<readonly ReplyTriageCandidateRaw[]> =>
	listReplyTriageCandidatesRaw(admin, {
		...input,
		exclude: isGroupConversationRow,
	});

export const getReplyTriageSettingsForWorkspace = async (
	workspaceId: string,
): Promise<ReplyTriageSettingsResult> =>
	getReplyTriageSettingsRaw(createAdminClient(), workspaceId);

export const saveReplyTriageSettingsForWorkspace = async (input: {
	readonly workspaceId: string;
	readonly enabled: boolean;
	readonly model: string;
	readonly contextMessages: number;
	readonly userId: string | null;
}): Promise<ReplyTriageSettings> =>
	saveReplyTriageSettingsRaw(createAdminClient(), input);

export const assignConversationByRule = async (input: {
	workspaceId: string;
	conversationId: string;
	ruleId?: string;
}): Promise<{ assignedTo: string } | null> => {
	return assignConversationByRuleRaw(createAdminClient(), input);
};

// BORD-444: WhatsApp Flows runtime registry + event persistence wrappers.
export const listWhatsappFlows = async (workspaceId: string) =>
	listWhatsappFlowsInSupabase(createAdminClient(), workspaceId);

export const getWhatsappFlowById = async (
	workspaceId: string,
	flowId: string,
) => getWhatsappFlowByIdInSupabase(createAdminClient(), workspaceId, flowId);

export const upsertWhatsappFlow = async (input: UpsertWhatsappFlowInput) =>
	upsertWhatsappFlowInSupabase(createAdminClient(), input);

export const validateWhatsappFlow = async (
	workspaceId: string,
	flowId: string,
) => validateWhatsappFlowInSupabase(createAdminClient(), workspaceId, flowId);

export const recordWhatsappFlowEvent = async (
	input: RecordWhatsappFlowEventInput,
) => recordWhatsappFlowEventInSupabase(createAdminClient(), input);

export const resolveWhatsappFlowForSend = async (
	input: ResolveWhatsappFlowForSendInput,
) => resolveWhatsappFlowForSendInSupabase(createAdminClient(), input);
