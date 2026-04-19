// Auto-generated façade — BORD-202
// This file re-exports from domain modules for backward compatibility.

export {
	resolveCallerWorkspaceFromSupabase,
	getWorkspaceAccessSettingsFromSupabase,
	createWorkspaceInviteInSupabase,
	revokeWorkspaceInviteInSupabase,
	removeWorkspaceMemberFromSupabase,
	updateWorkspaceMemberRoleInSupabase,
	getUserWorkspacesFromSupabase,
	createWorkspaceInSupabase,
	resolveOperatorAccessInSupabase,
	getWorkspaceContextFromSupabase,
	getSettingsOverviewFromSupabase,
	updateWorkspaceProfileInSupabase,
	updateChannelSettingsInSupabase,
	updateCustomerDataSettingsInSupabase,
	updateBillingSettingsInSupabase,
	updateDeveloperIntegrationsInSupabase,
	upsertWorkspaceSecretsInSupabase,
	validateWorkspaceSecretsInSupabase,
	resolveWorkspaceSecretInSupabase,
} from "./adapters/workspaces";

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

export {
	listTemplatesFromSupabase,
	createTemplateInSupabase,
	syncTemplatesFromMetaInSupabase,
} from "./adapters/templates";

export type { TemplateSyncSummary } from "./adapters/templates";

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

export {
	listConversationsFromSupabase,
	getConversationByIdFromSupabase,
	getInboxSummaryFromSupabase,
	writeAuditLogInSupabase,
	incrementUsageStatInSupabase,
	queueOutboxJobInSupabase,
	appendOutboundMessageInSupabase,
	createDraftOutboundMessageInSupabase,
} from "./adapters/messages";

export type { AuditLogWriteEntry } from "./adapters/messages";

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

export {
	recordWebhookDeliveryInSupabase,
	recordWebhookEventInSupabase,
	getWebhookEventByIdFromSupabase,
	ingestMetaWebhookInSupabase,
	replayWebhookDeliveryInSupabase,
	replayWebhookEventInSupabase,
} from "./adapters/webhook";

export {
	claimNextOutboxJobFromSupabase,
	completeOutboxJobInSupabase,
	failOutboxJobInSupabase,
	rateLimitOutboxJobInSupabase,
	executeOutboxJobInSupabase,
} from "./adapters/outbox";

export {
	createApiKeyInSupabase,
	listApiKeysFromSupabase,
	revokeApiKeyInSupabase,
	deleteApiKeyFromSupabase,
	validateApiKeyInSupabase,
} from "./adapters/settings";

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
