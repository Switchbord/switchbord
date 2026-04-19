export * from "./src/impl";
export { broadcastEvent, subscribeToWorkspace, workspaceChannelName, type BroadcastEventHandler, type BroadcastMessage } from "./src/broadcast";
export { MESSAGE_RECEIVED, MESSAGE_STATUS_UPDATED, CONVERSATION_UPDATED, CONTACT_UPDATED, CAMPAIGN_UPDATED, MESSAGE_CLASSIFIED, type BroadcastEventType } from "./src/broadcast-events";
export * from "./src/messaging-events";
export { classifyMessage, classifyAndTagMessage, MESSAGE_CATEGORY_INQUIRY, MESSAGE_CATEGORY_SUPPORT, MESSAGE_CATEGORY_COMPLAINT, MESSAGE_CATEGORY_OPT_OUT, MESSAGE_CATEGORY_GREETING, MESSAGE_CATEGORY_TRANSACTIONAL, MESSAGE_CATEGORY_OTHER, type MessageCategory } from "./src/classifier";
export { executeDailyRollup } from "./src/rollup";
export * from "./src/insights";
export {
	getModelPricing,
	calculateCost,
	updateDailyRollupCosts,
	checkTokenSpendSpike,
	type ModelPricingRow,
	type CostBreakdown,
	type SpikeAlertResult,
} from "./src/pricing";
export {
	executeRetentionSweep,
	type RetentionSweepResult,
} from "./src/adapters/retention";

// BORD-116: Full-text message search
export {
	searchMessages,
	searchConversations,
	type MessageSearchResult,
	type ConversationSearchResult,
	type SearchOptions,
} from "./src/adapters/message-search";

// BORD-119: Internal conversation notes
export {
	getConversationNotes,
	createConversationNote,
	updateConversationNote,
	deleteConversationNote,
	type ConversationNoteRow,
	type ConversationNoteWithAuthor,
} from "./src/adapters/conversation-notes";

// BORD-137: Custom contact fields
export {
	listFieldDefinitions,
	createCustomFieldDefinition,
	updateCustomFieldDefinition,
	deleteCustomFieldDefinition,
	setContactField,
	getContactFields,
	type ContactFieldDefinition,
	type ContactFieldType,
} from "./src/impl";

// BORD-139: SLA tracking — first response time targets and breach alerts
export {
	listSLAPolicies,
	createWorkspaceSLAPolicy,
	deleteWorkspaceSLAPolicy,
	applySLAToConversationInWorkspace,
	markFirstResponseInWorkspace,
	getBreachedConversationsInWorkspace,
	getWorkspaceSLAMetrics,
} from "./src/impl";

export type { SLAPolicy, SLAMetrics } from "./src/adapters/sla-tracking";
