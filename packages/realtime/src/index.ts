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

// Types
export type {
	RealtimeEventType,
	RealtimeEvent,
} from "./types";
export {
	MESSAGE_NEW,
	MESSAGE_UPDATED,
	CONVERSATION_UPDATED,
	CONVERSATION_CREATED,
	TYPING_START,
	TYPING_STOP,
} from "./types";

// Publish helpers (server-side)
export {
	publishMessageEvent,
	publishConversationEvent,
	publishTypingEvent,
} from "./broadcast";

// Subscribe helper (client-side)
export {
	subscribeToWorkspace,
	type WorkspaceEventCallbacks,
} from "./subscribe";
