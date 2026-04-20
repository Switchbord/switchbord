export * from "./impl";
export { createAdminClient } from "./admin-client";
export { DatabaseError, NotFoundError, AuthError } from "./errors";
export { broadcastEvent, subscribeToWorkspace, workspaceChannelName, type BroadcastEventHandler, type BroadcastMessage } from "./broadcast";
export { MESSAGE_RECEIVED, MESSAGE_STATUS_UPDATED, CONVERSATION_UPDATED, CONTACT_UPDATED, CAMPAIGN_UPDATED, MESSAGE_CLASSIFIED, type BroadcastEventType } from "./broadcast-events";
export * from "./messaging-events";
export { classifyMessage, classifyAndTagMessage, MESSAGE_CATEGORY_INQUIRY, MESSAGE_CATEGORY_SUPPORT, MESSAGE_CATEGORY_COMPLAINT, MESSAGE_CATEGORY_OPT_OUT, MESSAGE_CATEGORY_GREETING, MESSAGE_CATEGORY_TRANSACTIONAL, MESSAGE_CATEGORY_OTHER, type MessageCategory } from "./classifier";
export { executeDailyRollup } from "./rollup";
export * from "./insights";
export {
	getModelPricing,
	calculateCost,
	updateDailyRollupCosts,
	checkTokenSpendSpike,
	type ModelPricingRow,
	type CostBreakdown,
	type SpikeAlertResult,
} from "./pricing";
export {
	executeRetentionSweep,
	type RetentionSweepResult,
} from "./adapters/retention";

// BORD-116: Full-text message search
export {
	searchMessages,
	searchConversations,
	type MessageSearchResult,
	type ConversationSearchResult,
	type SearchOptions,
} from "./adapters/message-search";

// BORD-130: Bulk contact operations
export {
	bulkTagContacts,
	bulkAddToSegment,
	bulkDeleteContacts,
	bulkExportContacts,
} from "./impl";

// BORD-119: Internal conversation notes
export {
	getConversationNotes,
	createConversationNote,
	updateConversationNote,
	deleteConversationNote,
	type ConversationNoteRow,
	type ConversationNoteWithAuthor,
} from "./adapters/conversation-notes";

// BORD-134: Conversation routing — manual assign, reassign, unassign
export {
	assignConversation,
	unassignConversation,
	getWorkspaceOperators,
	getOperatorWorkload,
	type OperatorWithLoad,
} from "./adapters/conversation-routing";

// Also export convenience wrappers from impl (auto-create admin client)
export {
	assignConversationToOperator,
	unassignConversationFromOperator,
	listWorkspaceOperators,
	getOperatorCurrentWorkload,
} from "./impl";

// BORD-133: Campaign comparison dashboard
export {
	getCampaignComparisonV2,
	getCampaignTimeSeries,
} from "./impl";

export type {
	CampaignComparisonRow as CampaignComparisonRowV2,
	CampaignComparisonSortKey,
	CampaignTimeSeriesPoint,
} from "./adapters/campaign-comparison";

// BORD-135: Conversation labels — custom tags for organization
export {
	listWorkspaceLabels,
	createWorkspaceLabel,
	deleteWorkspaceLabel,
	addLabelToConversationInWorkspace,
	removeLabelFromConversationInWorkspace,
	getConversationLabelsInWorkspace,
} from "./impl";

export type { ConversationLabel } from "./adapters/conversation-labels";

// BORD-275: Workspace member management — invite by token + resend
export {
	getInviteByToken,
	acceptInviteByToken,
	resendWorkspaceInvite,
} from "./impl";

export type { InviteWithWorkspace } from "./adapters/members";

// BORD-138: Saved replies — canned responses for quick insertion
export {
	listSavedReplies,
	createWorkspaceSavedReply,
	updateWorkspaceSavedReply,
	deleteWorkspaceSavedReply,
	searchWorkspaceSavedReplies,
} from "./impl";

export type { SavedReply } from "./adapters/saved-replies";

// BORD-139: SLA tracking — first response time targets and breach alerts
export {
	listSLAPolicies,
	createWorkspaceSLAPolicy,
	deleteWorkspaceSLAPolicy,
	applySLAToConversationInWorkspace,
	markFirstResponseInWorkspace,
	getBreachedConversationsInWorkspace,
	getWorkspaceSLAMetrics,
} from "./impl";

export type { SLAPolicy, SLAMetrics } from "./adapters/sla-tracking";

// BORD-206: Segment preview adapter (audience preview count + contacts)
export {
	getSegmentPreviewCount,
	getSegmentPreviewContacts,
	getSegmentPreview,
	type PreviewContact,
} from "./adapters/segment-preview";

// BORD-275: Workspace member management with invite flow
export {
	resendWorkspaceInvite,
	getWorkspaceInviteByTokenRaw,
	acceptWorkspaceInviteByTokenRaw,
} from "./impl";

export type { InviteWithWorkspace } from "./adapters/members";
export { sendInviteEmail } from "./adapters/email-sender";

// BORD-276: Workspace switcher + multi-workspace support
export { listUserWorkspacesForUser } from "./impl";
export type { UserWorkspaceEntry } from "./adapters/workspaces";
