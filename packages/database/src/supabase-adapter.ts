// Auto-generated façade — BORD-202
// This file re-exports from domain modules for backward compatibility.

// BORD-130: Bulk contact operations
export {
	bulkAddToSegmentInSupabase,
	bulkDeleteContactsInSupabase,
	bulkExportContactsInSupabase,
	bulkTagContactsInSupabase,
} from "./adapters/bulk-contacts";
// ─── Call ingest (provider-agnostic inbound call → contact resolution) ───
export type {
	CallDirection,
	IngestInboundCallInput,
	IngestInboundCallResult,
} from "./adapters/call-ingest";
export {
	ingestInboundCall,
	resolveUsableCallerPhone,
} from "./adapters/call-ingest";
export type {
	CampaignComparisonRow,
	CampaignDeliveryAnalytics,
	CampaignDeliverySummary,
	DeliveryTimeBucket,
	ErrorBreakdownEntry,
} from "./adapters/campaign-analytics";
// BORD-88: Campaign delivery analytics
export {
	getCampaignComparison,
	getCampaignDeliveryAnalytics,
} from "./adapters/campaign-analytics";
export type {
	CampaignComparisonRow as CampaignComparisonRowV2,
	CampaignComparisonSortKey,
	CampaignTimeSeriesPoint,
} from "./adapters/campaign-comparison";
// BORD-133: Campaign comparison dashboard
export {
	getCampaignComparison as getCampaignComparisonV2,
	getCampaignTimeSeries,
} from "./adapters/campaign-comparison";
// ─── Campaigns ───
export {
	type CampaignMaterializationPreviewResult,
	type CampaignRecipientMaterializationResult,
	createCampaignInSupabase,
	dispatchCampaignInSupabase,
	getCampaignByIdFromSupabase,
	launchCampaignInSupabase,
	listCampaignsFromSupabase,
	materializeCampaignRecipientsInSupabase,
	pauseCampaignInSupabase,
	previewCampaignMaterializationInSupabase,
	reconcileCampaignRecipientStatusInSupabase,
	scheduleCampaignInSupabase,
	updateCampaignSettingsInSupabase,
} from "./adapters/campaigns";
// ─── Channels (extracted from workspaces) ───
export {
	buildCredentialStatus,
	createWebsiteWidgetChannel,
	createWorkspaceChannel,
	deactivateWorkspaceChannel,
	ensureDefaultChannel,
	getWebsiteWidgetChannelBySlug,
	listWebsiteWidgetChannels,
	listWorkspaceChannels,
	readPrimaryChannel,
	readPrimaryChannelIdentifiers,
	resolvePlatformCredentialStatuses,
	resolveWorkspaceChannel,
	resolveWorkspaceCredentialStatuses,
	resolveWorkspaceSecretInSupabase,
	setDefaultWorkspaceChannel,
	setWebsiteWidgetChannelEnabled,
	updateChannelSettingsInSupabase,
	updateWebsiteWidgetChannel,
	updateWorkspaceChannel,
	upsertWorkspaceSecretsInSupabase,
	validateWorkspaceSecretsInSupabase,
	workspaceSecretDescriptors,
} from "./adapters/channels";
export type {
	ConsentEventRecord,
	ConsentEventSource,
	ConsentEventType,
	ConsentOverrideResult,
	ConsentStateValue,
} from "./adapters/consent";
// ─── Consent ───
export {
	getConsentStateInSupabase,
	listConsentHistoryInSupabase,
	recordConsentEventInSupabase,
	recordConsentOverrideInSupabase,
} from "./adapters/consent";
// ─── Contact touchpoints (unified multi-channel timeline) ───
export type {
	ContactTouchpoint,
	ContactTouchpointChannel,
	ContactTouchpointCursor,
	ContactTouchpointDirection,
	ListContactTouchpointsInput,
	ListContactTouchpointsResult,
	RecordContactTouchpointInput,
	RecordContactTouchpointResult,
} from "./adapters/contact-touchpoints";
export {
	CONTACT_TOUCHPOINT_BODY_PREVIEW_MAX,
	CONTACT_TOUCHPOINT_CHANNELS,
	CONTACT_TOUCHPOINT_DIRECTIONS,
	listContactTouchpoints,
	recordContactTouchpoint,
} from "./adapters/contact-touchpoints";
export type {
	ContactDataExport,
	ContactInput,
	ContactPatch,
} from "./adapters/contacts";
// ─── Contacts ───
export {
	createContactInSupabase,
	deleteContactInSupabase,
	eraseContactDataFromSupabase,
	exportContactDataFromSupabase,
	importContactUpsert,
	listContactIdsFromSupabase,
	listContactsFromSupabase,
	listTagsFromSupabase,
	syncContactInSupabase,
	tagContactsInSupabase,
	updateContactInSupabase,
} from "./adapters/contacts";
// BORD-134: Conversation routing — manual assign, reassign, unassign
export {
	assignConversation,
	autoAssignConversationIfUnassigned,
	getOperatorWorkload,
	getWorkspaceOperators,
	type OperatorWithLoad,
	unassignConversation,
} from "./adapters/conversation-routing";
// ─── Conversations (extracted from messages) ───
export {
	buildConversationTagsFromLabels,
	buildQuickActions,
	type ConversationCursor,
	clearConversationUnreadInSupabase,
	computeNextConversationCursor,
	createConversationTag,
	fetchConversationLabelsByConversationIds,
	filterConversationIdsByLabels,
	getConversationByIdFromSupabase,
	getConversationByIdMarkingReadInSupabase,
	getInboxSummaryFromSupabase,
	type ListConversationMessagesInput,
	listConversationMessagesByOffsetFromSupabase,
	listConversationEnvelopesByIdsFromSupabase,
	listConversationMessagesFromSupabase,
	listConversationsByLabelsFromSupabase,
	listConversationsFromSupabase,
	listConversationsKeyset,
	mapConversationStatus,
	mapMessageDirection,
	mapMessageRow,
	markConversationReadInSupabase,
	markConversationUnreadInSupabase,
	resolveServiceWindowClosesAt,
	startConversationForContactInSupabase,
} from "./adapters/conversations";
// ─── Settings / Inbound webhooks ───
export {
	createInboundWebhookConfigInSupabase,
	deleteInboundWebhookConfigFromSupabase,
	getInboundWebhookConfigBySlugFromSupabase,
	type InboundWebhookActionType,
	type InboundWebhookConfig,
	type InboundWebhookConfigCreateResult,
	type InboundWebhookExecutionResult,
	type InboundWebhookMapping,
	type InboundWebhookRun,
	listInboundWebhookConfigsFromSupabase,
	listInboundWebhookRunsFromSupabase,
	processInboundWebhookInSupabase,
	signInboundWebhookPayload,
	updateInboundWebhookConfigInSupabase,
	verifyInboundWebhookSignature,
} from "./adapters/inbound-webhooks";
export type { UsageStats } from "./adapters/insights";
export {
	getOperationsSnapshotFromSupabase,
	getRuntimeStatusFromSupabase,
	getUsageStatsFromSupabase,
	listAccountAlertsFromSupabase,
	listAuditLogsFromSupabase,
	listOutboxJobsFromSupabase,
	listWebhookDeliveriesFromSupabase,
	listWebhookRejectionsFromSupabase,
} from "./adapters/insights";
// ─── Interactive Messages ───
export {
	sendListMessage,
	sendQuickReply,
} from "./adapters/interactive-messages";
export { listJourneysFromSupabase } from "./adapters/journeys";
// ─── Members (extracted from workspaces) ───
export {
	_countWorkspaceMembersInSupabase,
	_readWorkspaceMembership,
	acceptMatchingInviteInSupabase,
	acceptWorkspaceInviteByToken,
	createWorkspaceInviteInSupabase,
	ensureOwnerDemotionSafe,
	ensureWorkspaceRoleCanMutateMembers,
	getWorkspaceAccessSettingsFromSupabase,
	getWorkspaceInviteByToken,
	type InviteWithWorkspace,
	listWorkspaceInvitesInSupabase,
	listWorkspaceMembersInSupabase,
	loadWorkspaceMemberRole,
	mapWorkspaceInviteRow,
	removeWorkspaceMemberFromSupabase,
	resendWorkspaceInviteInSupabase,
	resolveUserEmailById,
	revokeWorkspaceInviteInSupabase,
	updateWorkspaceMemberRoleInSupabase,
	upsertWorkspaceMembership,
} from "./adapters/members";
export type { AuditLogWriteEntry } from "./adapters/messages";
// ─── Messages ───
export {
	appendOutboundMessageInSupabase,
	applyProviderStatusUpdate,
	createDraftOutboundMessageInSupabase,
	dispatchMessageViaMetaInSupabase,
	ensureChannelForSignal,
	failMessageDispatchInSupabase,
	findOrCreateConversation,
	findOrCreateOutboundConversationInSupabase,
	incrementUsageStatInSupabase,
	insertAuditLog,
	insertMessageEvent,
	loadMessageDispatchContext,
	mapProviderMessageStatus,
	mergeMessagePayload,
	queueOutboxJobInSupabase,
	resolveServiceWindowState,
	softDeleteMessageInSupabase,
	upsertInboundMessage,
	writeAuditLogInSupabase,
} from "./adapters/messages";
export {
	type MetaCapiBinding,
	resolveMetaCapiBindingForChannel,
	upsertMetaCapiBindingInSupabase,
} from "./adapters/meta-capi-bindings";
export {
	dispatchMetaCapiEventInSupabase,
	type MetaCapiDispatchResult,
} from "./adapters/meta-capi-dispatch";
export {
	buildMetaCapiEventId,
	hashMetaCapiPayload,
	type MetaCapiEventName,
	type QueueMetaCapiEventInput,
	queueMetaCapiEventInSupabase,
} from "./adapters/meta-capi-events";
export { queueLeadCapiEventForAttribution } from "./adapters/meta-capi-lead-events";
export { buildBusinessMessagingCapiPayload } from "./adapters/meta-capi-payload";
export {
	getMetaCapiHealthSummary,
	type MetaCapiHealthSummary,
} from "./adapters/meta-capi-reporting";
export {
	findBestCtwaAttributionForContact,
	queuePurchaseCapiEvent,
	queueQuoteRequestedCapiEvent,
} from "./adapters/meta-capi-reservation-events";
export {
	queueTravelContextCapiEventsForConversation,
	type TravelContextCapiQueueResult,
} from "./adapters/meta-capi-travel-context-events";
export type {
	WorkspaceMetaPhoneNumberImportResult,
	WorkspaceMetaPhoneNumberListItem,
	WorkspaceMetaPhoneNumberListResult,
} from "./adapters/meta-phone-numbers";
export {
	importWorkspaceMetaPhoneNumber,
	listWorkspaceMetaPhoneNumbers,
} from "./adapters/meta-phone-numbers";
export type {
	MetaUsageCampaignRow,
	MetaUsageCategory,
	MetaUsageCategoryRow,
	MetaUsageCountryRow,
	MetaUsageOverview,
	MetaUsageSeriesPoint,
	MetaUsageTotals,
	MetaUsageWindow,
} from "./adapters/observability-meta-usage";
export {
	calculateEstimatedMetaCost,
	getMetaUsageByCampaign,
	getMetaUsageOverview,
	META_USAGE_CATEGORY_RATES_USD,
} from "./adapters/observability-meta-usage";
// ─── Outbox ───
export {
	claimNextOutboxJobFromSupabase,
	claimNextRealtimeOutboxJobFromSupabase,
	completeOutboxJobInSupabase,
	executeOutboxJobInSupabase,
	failOutboxJobInSupabase,
	getOutboxBacklogSnapshotFromSupabase,
	type OutboxBacklogSnapshot,
	rateLimitOutboxJobInSupabase,
} from "./adapters/outbox";
export {
	ensureWhatsappProviderAccountForChannel,
	ensureWhatsappProviderAccountForWaba,
	listWhatsappProviderAccounts,
	type ResolvedWhatsappProviderAccount,
	resolveWhatsappProviderAccountForChannel,
	WHATSAPP_PROVIDER,
	WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND,
} from "./adapters/provider-accounts";
// ─── Insights ───
export { syncResponderRunFromDraftReviewInSupabase } from "./adapters/responder-run-sync";
export type {
	RecordResponderRunProposalResult,
	ResponderReviewMetrics,
} from "./adapters/responder-runs";
export {
	getResponderReviewMetricsInSupabase,
	recordResponderRunProposalInSupabase,
} from "./adapters/responder-runs";
// BORD-90: Audience segmentation
export {
	buildSegmentQuery,
	getSegmentContactCount,
	previewSegment,
} from "./adapters/segment-builder";
// ─── Settings / API Keys ───
export {
	createApiKeyInSupabase,
	deleteApiKeyFromSupabase,
	listApiKeysFromSupabase,
	revokeApiKeyInSupabase,
	validateApiKeyInSupabase,
} from "./adapters/settings";
export type {
	TemplatePerformanceRow,
	TemplateVersionPerformanceEvent,
	TemplateVersionPerformanceRollup,
	TemplateVersionPerformanceRollupOptions,
} from "./adapters/template-version-performance";
export { getTemplateVersionPerformanceRollupsFromSupabase } from "./adapters/template-version-performance";
export type { TemplateSyncSummary } from "./adapters/templates";
// ─── Templates ───
export {
	createTemplateInSupabase,
	fetchTemplateComponentsForWorkspace,
	fetchTemplateMenuForWorkspace,
	listTemplatesFromSupabase,
	syncTemplatesFromMetaInSupabase,
	updateTemplateOrganizationInSupabase,
} from "./adapters/templates";
export {
	compileTransactionalTemplateComponents,
	sendTransactionalTemplateInSupabase,
	TransactionalTemplateSendError,
	type TransactionalTemplateSendInput,
	type TransactionalTemplateSendResult,
	type TransactionalTemplateVariablesInput,
} from "./adapters/transactional-template-sends";
// Twenty CRM foundation (BORD-1001): dry-run ledger + settings, no network.
export {
	buildTwentyCrmEventId,
	stableJson,
	type TwentyCrmEventAction,
	type TwentyCrmEventIdInput,
	type TwentyCrmEventSource,
} from "./adapters/twenty-crm-events";
export {
	type GetTwentyCrmSettingsInput,
	getTwentyCrmSettingsFromSupabase,
	markTwentyCrmSettingsSyncResultInSupabase,
	readTwentyCrmApiKey,
	TWENTY_CRM_API_KEY_SECRET_KIND,
	type TwentyCrmMode,
	type TwentyCrmWorkspaceSettings,
	type UpsertTwentyCrmSettingsInput,
	upsertTwentyCrmSettingsInSupabase,
} from "./adapters/twenty-crm-settings";
export {
	type ClaimTwentyCrmSyncEventInput,
	claimNextTwentyCrmSyncEventInSupabase,
	getTwentyCrmSyncEventByEventIdFromSupabase,
	markTwentyCrmSyncEventCompletedInSupabase,
	markTwentyCrmSyncEventDryRunInSupabase,
	markTwentyCrmSyncEventFailedInSupabase,
	markTwentyCrmSyncEventInFlightInSupabase,
	markTwentyCrmSyncEventSkippedInSupabase,
	type RecordTwentyCrmSyncEventInput,
	recordTwentyCrmSyncEventInSupabase,
	type TwentyCrmSyncEvent,
	type TwentyCrmSyncStatus,
} from "./adapters/twenty-crm-sync";
export {
	DEFAULT_USER_INBOX_PREFERENCES,
	getUserSettingsProfileFromSupabase,
	normalizeUserSettingsPreferences,
	resetUserInboxPreferencesInSupabase,
	type UserSettingsProfile,
	updateUserSettingsProfileInSupabase,
} from "./adapters/user-settings";
// ─── Webhooks ───
export {
	getWebhookEventByIdFromSupabase,
	ingestMetaWebhookInSupabase,
	recordWebhookDeliveryInSupabase,
	recordWebhookEventInSupabase,
	replayWebhookDeliveryInSupabase,
	replayWebhookEventInSupabase,
} from "./adapters/webhook";
export type {
	DomainEventCountRow,
	DomainEventFamily,
	DomainEventSeverity,
	HandleDomainWebhookFieldInput,
	HandleDomainWebhookFieldResult,
} from "./adapters/webhook-domain";
// ─── Webhook domain events (BORD-298 + BORD-299) ───
export {
	DOMAIN_EVENT_FIELDS,
	getDomainEventCounts,
	handleDomainWebhookField,
	isDomainEventField,
} from "./adapters/webhook-domain";
// BORD-444: WhatsApp Flows runtime registry + event persistence foundation.
export {
	getWhatsappFlowByIdInSupabase,
	listWhatsappFlowsInSupabase,
	normalizeWhatsappFlowStatus,
	type RecordWhatsappFlowEventInput,
	type ResolvedWhatsappFlowForSend,
	type ResolveWhatsappFlowForSendInput,
	recordWhatsappFlowEventInSupabase,
	resolveWhatsappFlowForSendInSupabase,
	type UpsertWhatsappFlowInput,
	upsertWhatsappFlowInSupabase,
	type ValidationResult,
	validateWhatsappFlowInSupabase,
	validateWhatsappFlowJsonLocally,
	type WhatsappFlowDetail,
	type WhatsappFlowMetaStatus,
	type WhatsappFlowRuntimeStatus,
	type WhatsappFlowSummary,
	type WhatsappFlowValidationIssue,
} from "./adapters/whatsapp-flows";
// ─── Workflows ───
export {
	type CallMissedWorkflowRunInput,
	createDraftWorkflowDefinitionInSupabase,
	listWorkflowDefinitionsFromSupabase,
	runWebhookWorkflowDryRunInSupabase,
	type WebhookWorkflowDryRunInput,
	type WorkflowDefinition,
	type WorkflowDefinitionActionSummary,
	type WorkflowDefinitionCreateInput,
	type WorkflowDefinitionStatus,
	type WorkflowRunExecutionSummary,
	type WorkflowRunStatus,
	type WorkflowRunStepStatus,
	type WorkflowTriggerType,
} from "./adapters/workflows";
// ─── Workspaces ───
export {
	createWorkspaceInSupabase,
	defaultBillingSettings,
	defaultCustomerDataSettings,
	defaultDeveloperIntegrations,
	formatWorkspaceNameFromSlug,
	getSettingsOverviewFromSupabase,
	getUserWorkspacesFromSupabase,
	getWorkspaceContextFromSupabase,
	listUserWorkspaces,
	mergeWorkspaceMetadata,
	normalizeEmail,
	patchBillingSettingsInSupabase,
	readSettingsMetadata,
	resolveCallerWorkspaceFromSupabase,
	resolveDeveloperEndpoints,
	resolveOnboardingStatus,
	resolveOperatorAccessInSupabase,
	resolveWorkspaceContext,
	type UserWorkspaceEntry,
	updateBillingSettingsInSupabase,
	updateCustomerDataSettingsInSupabase,
	updateDeveloperIntegrationsInSupabase,
	updateWorkspaceProfileInSupabase,
} from "./adapters/workspaces";
