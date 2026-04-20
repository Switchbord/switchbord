// Auto-generated façade — BORD-202
// This file re-exports from domain modules for backward compatibility.

// ─── Workspaces ───
export {
	normalizeEmail,
	formatWorkspaceNameFromSlug,
	defaultCustomerDataSettings,
	defaultBillingSettings,
	defaultDeveloperIntegrations,
	resolveDeveloperEndpoints,
	resolveOnboardingStatus,
	readSettingsMetadata,
	mergeWorkspaceMetadata,
	resolveCallerWorkspaceFromSupabase,
	listUserWorkspaces,
	type UserWorkspaceEntry,
	getUserWorkspacesFromSupabase,
	createWorkspaceInSupabase,
	resolveOperatorAccessInSupabase,
	getWorkspaceContextFromSupabase,
	getSettingsOverviewFromSupabase,
	resolveWorkspaceContext,
	updateWorkspaceProfileInSupabase,
	updateCustomerDataSettingsInSupabase,
	updateBillingSettingsInSupabase,
	updateDeveloperIntegrationsInSupabase,
} from "./adapters/workspaces";

// ─── Channels (extracted from workspaces) ───
export {
	buildCredentialStatus,
	resolvePlatformCredentialStatuses,
	resolveWorkspaceCredentialStatuses,
	workspaceSecretDescriptors,
	readPrimaryChannel,
	ensureDefaultChannel,
	updateChannelSettingsInSupabase,
	readPrimaryChannelIdentifiers,
	upsertWorkspaceSecretsInSupabase,
	validateWorkspaceSecretsInSupabase,
	resolveWorkspaceSecretInSupabase,
} from "./adapters/channels";

// ─── Members (extracted from workspaces) ───
export {
	_readWorkspaceMembership,
	resolveUserEmailById,
	upsertWorkspaceMembership,
	listWorkspaceMembersInSupabase,
	ensureWorkspaceRoleCanMutateMembers,
	loadWorkspaceMemberRole,
	ensureOwnerDemotionSafe,
	_countWorkspaceMembersInSupabase,
	mapWorkspaceInviteRow,
	listWorkspaceInvitesInSupabase,
	getWorkspaceAccessSettingsFromSupabase,
	createWorkspaceInviteInSupabase,
	revokeWorkspaceInviteInSupabase,
	removeWorkspaceMemberFromSupabase,
	updateWorkspaceMemberRoleInSupabase,
	acceptMatchingInviteInSupabase,
	getWorkspaceInviteByToken,
	acceptWorkspaceInviteByToken,
	resendWorkspaceInviteInSupabase,
	type InviteWithWorkspace,
} from "./adapters/members";

// ─── Contacts ───
export {
	listContactsFromSupabase,
	listTagsFromSupabase,
	syncContactInSupabase,
	exportContactDataFromSupabase,
	eraseContactDataFromSupabase,
	createContactInSupabase,
	updateContactInSupabase,
	deleteContactInSupabase,
	tagContactsInSupabase,
} from "./adapters/contacts";

export type {
	ContactDataExport,
	ContactInput,
	ContactPatch,
} from "./adapters/contacts";

// BORD-130: Bulk contact operations
export {
	bulkTagContactsInSupabase,
	bulkAddToSegmentInSupabase,
	bulkDeleteContactsInSupabase,
	bulkExportContactsInSupabase,
} from "./adapters/bulk-contacts";

// ─── Conversations (extracted from messages) ───
export {
	mapMessageDirection,
	mapConversationStatus,
	resolveServiceWindowClosesAt,
	mapMessageRow,
	createConversationTag,
	buildQuickActions,
	listConversationsFromSupabase,
	getConversationByIdFromSupabase,
	getInboxSummaryFromSupabase,
} from "./adapters/conversations";

// ─── Templates ───
export {
	listTemplatesFromSupabase,
	createTemplateInSupabase,
	syncTemplatesFromMetaInSupabase,
} from "./adapters/templates";

export type { TemplateSyncSummary } from "./adapters/templates";

// ─── Campaigns ───
export {
	listCampaignsFromSupabase,
	getCampaignByIdFromSupabase,
	createCampaignInSupabase,
	launchCampaignInSupabase,
	pauseCampaignInSupabase,
	scheduleCampaignInSupabase,
	dispatchCampaignInSupabase,
} from "./adapters/campaigns";

export {
	listJourneysFromSupabase,
} from "./adapters/journeys";

// ─── Messages ───
export {
	insertAuditLog,
	writeAuditLogInSupabase,
	incrementUsageStatInSupabase,
	queueOutboxJobInSupabase,
	appendOutboundMessageInSupabase,
	createDraftOutboundMessageInSupabase,
	mapProviderMessageStatus,
	resolveServiceWindowState,
	ensureChannelForSignal,
	findOrCreateConversation,
	insertMessageEvent,
	upsertInboundMessage,
	applyProviderStatusUpdate,
	failMessageDispatchInSupabase,
	mergeMessagePayload,
	loadMessageDispatchContext,
	dispatchMessageViaMetaInSupabase,
} from "./adapters/messages";

export type { AuditLogWriteEntry } from "./adapters/messages";

// ─── Insights ───
export {
	getRuntimeStatusFromSupabase,
	listWebhookDeliveriesFromSupabase,
	listWebhookRejectionsFromSupabase,
	listOutboxJobsFromSupabase,
	listAccountAlertsFromSupabase,
	listAuditLogsFromSupabase,
	getOperationsSnapshotFromSupabase,
	getUsageStatsFromSupabase,
} from "./adapters/insights";

export type { UsageStats } from "./adapters/insights";

// ─── Webhooks ───
export {
	recordWebhookDeliveryInSupabase,
	recordWebhookEventInSupabase,
	getWebhookEventByIdFromSupabase,
	ingestMetaWebhookInSupabase,
	replayWebhookDeliveryInSupabase,
	replayWebhookEventInSupabase,
} from "./adapters/webhook";

// ─── Outbox ───
export {
	claimNextOutboxJobFromSupabase,
	completeOutboxJobInSupabase,
	failOutboxJobInSupabase,
	rateLimitOutboxJobInSupabase,
	executeOutboxJobInSupabase,
} from "./adapters/outbox";

// ─── Settings / API Keys ───
export {
	createApiKeyInSupabase,
	listApiKeysFromSupabase,
	revokeApiKeyInSupabase,
	deleteApiKeyFromSupabase,
	validateApiKeyInSupabase,
} from "./adapters/settings";

// ─── Consent ───
export {
	recordConsentEventInSupabase,
	getConsentStateInSupabase,
	listConsentHistoryInSupabase,
} from "./adapters/consent";

export type {
	ConsentEventType,
	ConsentEventSource,
	ConsentStateValue,
	ConsentEventRecord,
} from "./adapters/consent";

// ─── Interactive Messages ───
export {
	sendQuickReply,
	sendListMessage,
} from "./adapters/interactive-messages";

// BORD-90: Audience segmentation
export {
	buildSegmentQuery,
	previewSegment,
	getSegmentContactCount,
} from "./adapters/segment-builder";

// BORD-88: Campaign delivery analytics
export {
	getCampaignDeliveryAnalytics,
	getCampaignComparison,
} from "./adapters/campaign-analytics";

export type {
	CampaignDeliverySummary,
	DeliveryTimeBucket,
	ErrorBreakdownEntry,
	CampaignDeliveryAnalytics,
	CampaignComparisonRow,
} from "./adapters/campaign-analytics";

// BORD-134: Conversation routing — manual assign, reassign, unassign
export {
	assignConversation,
	unassignConversation,
	getWorkspaceOperators,
	getOperatorWorkload,
	type OperatorWithLoad,
} from "./adapters/conversation-routing";

// BORD-133: Campaign comparison dashboard
export {
	getCampaignComparison as getCampaignComparisonV2,
	getCampaignTimeSeries,
} from "./adapters/campaign-comparison";

export type {
	CampaignComparisonRow as CampaignComparisonRowV2,
	CampaignComparisonSortKey,
	CampaignTimeSeriesPoint,
} from "./adapters/campaign-comparison";
