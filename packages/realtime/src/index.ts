/**
 * @repo/realtime — Supabase Broadcast helpers for workspace realtime events.
 *
 * BORD-203: Replaces postgres_changes subscriptions with channel-based pub/sub.
 *
 * ── Migration Guide ───────────────────────────────────────────────────
 *
 * BEFORE (postgres_changes):
 * ```ts
 * const channel = supabase
 *   .channel(`workspace-inbox:${workspaceId}`)
 *   .on("postgres_changes", { event: "*", schema: "public", table: "messages",
 *     filter: `workspace_id=eq.${workspaceId}` }, handleMessageChange)
 *   .on("postgres_changes", { event: "*", schema: "public", table: "conversations",
 *     filter: `workspace_id=eq.${workspaceId}` }, handleConversationChange)
 *   .subscribe();
 * ```
 *
 * AFTER (Broadcast):
 * ```ts
 * const unsubscribe = subscribeToWorkspace(supabase, workspaceId, {
 *   onMessageNew: (payload) => queueConversationRefresh(payload.conversationId),
 *   onMessageUpdated: (payload) => queueConversationRefresh(payload.conversationId),
 *   onConversationUpdated: (payload) => queueConversationRefresh(payload.conversationId),
 * });
 * ```
 *
 * FEATURE FLAG:
 * Set USE_BROADCAST_REALTIME=true (env var) to use Broadcast as primary.
 * When false or unset, the existing postgres_changes path is used.
 *
 * TRANSITION PATH:
 * 1. Dual-mode (current): Both systems run; feature flag selects primary.
 * 2. Broadcast-only (next): Remove postgres_changes code after production verification.
 * ──────────────────────────────────────────────────────────────────────
 */

// Publish helpers (server-side)
export {
	publishConversationEvent,
	publishMessageEvent,
	publishTypingEvent,
} from "./broadcast";
// Subscribe helper (client-side)
export {
	subscribeToWorkspace,
	subscribeToWorkspaceGeneric,
	type WorkspaceEventCallbacks,
	workspaceChannelNames,
} from "./subscribe";
// Types
export type {
	BroadcastEventType,
	ConnectorDraftRunOutcomeEnvelope,
	InboxRealtimeConversationEnvelope,
	InboxRealtimeMessageEnvelope,
	RealtimeEvent,
	RealtimeEventType,
} from "./types";
export {
	CAMPAIGN_UPDATED,
	CONNECTOR_DRAFT_RUN_COMPLETED,
	CONNECTOR_DRAFT_RUN_FAILED,
	CONNECTOR_DRAFT_RUN_STARTED,
	CONTACT_UPDATED,
	CONVERSATION_CREATED,
	CONVERSATION_UPDATED,
	CONVERSATION_UPDATED_DB,
	MESSAGE_CLASSIFIED,
	MESSAGE_NEW,
	// Database broadcast event aliases (safe for client import)
	MESSAGE_RECEIVED,
	MESSAGE_STATUS_UPDATED,
	MESSAGE_UPDATED,
	TEMPLATE_UPDATED,
	TYPING_START,
	TYPING_STOP,
} from "./types";
