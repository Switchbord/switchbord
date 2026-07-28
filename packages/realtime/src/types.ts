/**
 * BORD-203: Broadcast event types for Supabase Broadcast channels.
 *
 * ── Migration Guide ───────────────────────────────────────────────────
 *
 * This package provides the realtime layer that replaces postgres_changes
 * subscriptions with Supabase Broadcast (channel-based pub/sub).
 *
 * WHY MIGRATE?
 * - postgres_changes relies on database triggers and WAL logical replication,
 *   which adds load to the DB and does not scale well for multi-team workspaces.
 * - Supabase Broadcast uses ephemeral in-memory channels — zero DB overhead,
 *   sub-100ms latency, and supports private channel auth via RLS claims.
 * - PLATFORM_ARCHITECTURE.md mandates Broadcast over postgres_changes.
 *
 * TRANSITION PATH:
 * 1. **Dual-mode** (current): Both Broadcast and postgres_changes run in
 *    parallel. The feature flag `USE_BROADCAST_REALTIME` controls which is
 *    primary; the other serves as fallback.
 * 2. **Broadcast-only** (next): Once verified in production, remove the
 *    postgres_changes subscription path entirely and delete the fallback code.
 *
 * EVENT LIFECYCLE:
 * - Server-side mutation → publishXxxEvent() → Supabase Broadcast channel
 * - Client-side subscription → subscribeToWorkspace() → callback invoked
 *
 * CHANNEL NAMING:
 * - Messages channel:    `workspace:{workspaceId}:messages`
 * - Conversations channel: `workspace:{workspaceId}:conversations`
 * - Typing channel:      `workspace:{workspaceId}:typing`
 *
 * All channels use `{ broadcast: { self: true } }` so the publisher's own
 * tab also receives the event, maintaining consistency with the previous
 * postgres_changes behaviour where every connected client was notified.
 * ──────────────────────────────────────────────────────────────────────
 */

// ---------------------------------------------------------------------------
// Event type constants
// ---------------------------------------------------------------------------

/** A new message was created (inbound or outbound). */
export const MESSAGE_NEW = "message.new" as const;
// DATABASE broadcast event aliases — re-exported here so client components
// can import from @repo/realtime instead of @repo/database, which would
// pull pg (Node.js native) into the browser bundle.
export const MESSAGE_RECEIVED = "message_received" as const;
export const MESSAGE_STATUS_UPDATED = "message_status_updated" as const;
export const CONVERSATION_UPDATED_DB = "conversation_updated" as const;
export const CONTACT_UPDATED = "contact_updated" as const;
export const CAMPAIGN_UPDATED = "campaign_updated" as const;
export const TEMPLATE_UPDATED = "template_updated" as const;
export const MESSAGE_CLASSIFIED = "message_classified" as const;
// BORD-738: GB-Agent connector draft run terminal-state events. Published by
// the worker on the workspace :conversations channel so the inbox can retire
// the in-flight "thinking" affordance the instant a run resolves.
export const CONNECTOR_DRAFT_RUN_STARTED =
	"connector_draft_run_started" as const;
export const CONNECTOR_DRAFT_RUN_COMPLETED =
	"connector_draft_run_completed" as const;
export const CONNECTOR_DRAFT_RUN_FAILED = "connector_draft_run_failed" as const;

export type BroadcastEventType =
	| typeof MESSAGE_RECEIVED
	| typeof MESSAGE_STATUS_UPDATED
	| typeof CONVERSATION_UPDATED_DB
	| typeof CONTACT_UPDATED
	| typeof CAMPAIGN_UPDATED
	| typeof TEMPLATE_UPDATED
	| typeof MESSAGE_CLASSIFIED
	| typeof CONNECTOR_DRAFT_RUN_STARTED
	| typeof CONNECTOR_DRAFT_RUN_COMPLETED
	| typeof CONNECTOR_DRAFT_RUN_FAILED;
/** An existing message was updated (e.g. status change). */
export const MESSAGE_UPDATED = "message.updated" as const;
/** A conversation was updated (status, assignee, labels, etc.). */
export const CONVERSATION_UPDATED = "conversation.updated" as const;
/** A new conversation was created. */
export const CONVERSATION_CREATED = "conversation.created" as const;
/** A user started typing in a conversation. */
export const TYPING_START = "typing.start" as const;
/** A user stopped typing in a conversation. */
export const TYPING_STOP = "typing.stop" as const;

/**
 * Union of all broadcast event types used by @repo/realtime.
 */
export type RealtimeEventType =
	| typeof MESSAGE_NEW
	| typeof MESSAGE_UPDATED
	| typeof CONVERSATION_UPDATED
	| typeof CONVERSATION_CREATED
	| typeof TYPING_START
	| typeof TYPING_STOP;

// ---------------------------------------------------------------------------
// Event payload shapes
// ---------------------------------------------------------------------------

/**
 * BORD-782 P2-C-3: optional row-carrying inbox message envelope.
 *
 * Producers may publish one of two shapes during rollout:
 *
 * 1. Legacy flat payload — `conversationId` / `conversation_id` plus the
 *    message fields at the top level. Clients MUST use fetch fallback.
 * 2. Direct-apply envelope — `conversationId`, optional `message`, optional
 *    `conversation`. Clients MAY write those records directly when their
 *    payload-direct flag is enabled, but MUST retain fetch fallback forever.
 *
 * The row payloads intentionally stay loose here because @repo/realtime must
 * remain browser-safe and should not import @repo/domain/@repo/database.
 */
export interface InboxRealtimeMessageEnvelope {
	readonly conversationId: string;
	readonly messageId?: string;
	// BORD-782 P2-C-3: optional direct-apply payloads. During rollout,
	// clients must treat these as opportunistic: write them directly when
	// the payload-direct flag is on, but keep fetch fallback for legacy
	// producers and schema drift.
	readonly message?: Record<string, unknown>;
	readonly conversation?: Record<string, unknown>;
}

export interface InboxRealtimeConversationEnvelope {
	readonly conversationId: string;
	readonly conversation?: Record<string, unknown>;
}

/**
 * BORD-738: GB-Agent connector draft run terminal-state broadcast payload.
 * Carried by CONNECTOR_DRAFT_RUN_COMPLETED / CONNECTOR_DRAFT_RUN_FAILED.
 *
 * Soft-end (PR B): `completed` broadcasts additionally carry the bounded
 * terminal shape (connector status / persisted route / finalizer action and the
 * closed-enum no-reply reason) so the inbox can distinguish a quiet `no_reply`
 * from an amber `human_review` without re-querying. Every added field is
 * OPTIONAL — an older worker (or an older client) must keep working during a
 * rolling deploy.
 */
export interface ConnectorDraftRunOutcomeEnvelope {
	readonly runId: string;
	readonly conversationId: string;
	readonly status: "started" | "completed" | "failed";
	readonly inboundMessageId?: string;
	readonly reason?: string;
	readonly connectorStatus?: "draft_created" | "human_review" | "no_reply";
	readonly route?: "draft_reply" | "human_review" | "no_reply";
	readonly action?: "created_draft" | "duplicate_skipped" | "skipped_no_draft";
	readonly noReplyReason?: string;
}

export interface RealtimeEvent {
	readonly type: RealtimeEventType;
	readonly payload: Record<string, unknown>;
	readonly timestamp: string;
}
