/**
 * BORD-203: Broadcast publish helpers for Supabase Realtime.
 *
 * Each helper publishes a domain event to the appropriate workspace-scoped
 * Broadcast channel. The calls are fire-and-forget — broadcast failures are
 * logged but never propagated, so API/worker writes are never blocked.
 *
 * AUDIT OF EXISTING postgres_changes SUBSCRIPTIONS (pre-migration):
 * ─────────────────────────────────────────────────────────────────────
 * 1. inbox-workspace.tsx line 469-491:
 *    - Table: messages, Event: *, Filter: workspace_id=eq.{workspaceId}
 *    → Replaced by: publishMessageEvent(workspaceId, { type: MESSAGE_NEW })
 *    → Replaced by: publishMessageEvent(workspaceId, { type: MESSAGE_UPDATED })
 *
 * 2. inbox-workspace.tsx line 481-491:
 *    - Table: conversations, Event: *, Filter: workspace_id=eq.{workspaceId}
 *    → Replaced by: publishConversationEvent(workspaceId, { type: CONVERSATION_UPDATED })
 *    → Replaced by: publishConversationEvent(workspaceId, { type: CONVERSATION_CREATED })
 *
 * 3. welcome-wizard.tsx line 488-501:
 *    - Table: messages, Event: INSERT, Filter: provider_message_id=eq.{id}
 *    → NOT migrated here (wizard-specific, will be addressed separately)
 * ─────────────────────────────────────────────────────────────────────
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { RealtimeEvent, RealtimeEventType } from "./types";

// ---------------------------------------------------------------------------
// Channel naming
// ---------------------------------------------------------------------------

const messagesChannel = (workspaceId: string) =>
	`workspace:${workspaceId}:messages`;
const conversationsChannel = (workspaceId: string) =>
	`workspace:${workspaceId}:conversations`;
const typingChannel = (workspaceId: string) =>
	`workspace:${workspaceId}:typing`;

// ---------------------------------------------------------------------------
// Internal: send a broadcast event and clean up the channel
// ---------------------------------------------------------------------------

const sendAndCleanup = async (
	client: SupabaseClient,
	channelName: string,
	event: RealtimeEvent,
): Promise<void> => {
	let channel: RealtimeChannel | null = null;
	try {
		channel = client.channel(channelName, {
			broadcast: { self: true },
		});
		await channel.send({
			type: "broadcast",
			event: event.type,
			payload: { ...event.payload, _timestamp: event.timestamp },
		});
	} catch (error) {
		console.error(
			`[realtime] Failed to publish ${event.type} to ${channelName}:`,
			error,
		);
	} finally {
		if (channel) {
			void client.removeChannel(channel);
		}
	}
};

// ---------------------------------------------------------------------------
// Create a Supabase admin client lazily (server-side only)
// ---------------------------------------------------------------------------

let _adminClient: SupabaseClient | null = null;

const getAdminClient = async (): Promise<SupabaseClient> => {
	if (_adminClient) return _adminClient;
	// Lazy-import to avoid circular / server-only dependency at module level.
	const { createAdminClient } = await import("@repo/database");
	_adminClient = createAdminClient();
	return _adminClient;
};

// ---------------------------------------------------------------------------
// Public API: publish helpers
// ---------------------------------------------------------------------------

/**
 * Publish a message-related event to the workspace messages channel.
 *
 * Use after:
 * - Creating a message (inbound or outbound)
 * - Updating message status (delivered, read, failed, etc.)
 */
export const publishMessageEvent = async (
	workspaceId: string,
	event: {
		type: RealtimeEventType;
		payload: Record<string, unknown>;
	},
): Promise<void> => {
	try {
		const client = await getAdminClient();
		await sendAndCleanup(client, messagesChannel(workspaceId), {
			type: event.type,
			payload: event.payload,
			timestamp: new Date().toISOString(),
		});
	} catch (error) {
		// Broadcast is best-effort. Log but never throw.
		console.error(
			`[realtime] publishMessageEvent failed for workspace ${workspaceId}:`,
			error,
		);
	}
};

/**
 * Publish a conversation-related event to the workspace conversations channel.
 *
 * Use after:
 * - Creating a new conversation
 * - Updating conversation status (open, resolved, archived, etc.)
 * - Changing conversation assignee, labels, or other metadata
 */
export const publishConversationEvent = async (
	workspaceId: string,
	event: {
		type: RealtimeEventType;
		payload: Record<string, unknown>;
	},
): Promise<void> => {
	try {
		const client = await getAdminClient();
		await sendAndCleanup(client, conversationsChannel(workspaceId), {
			type: event.type,
			payload: event.payload,
			timestamp: new Date().toISOString(),
		});
	} catch (error) {
		console.error(
			`[realtime] publishConversationEvent failed for workspace ${workspaceId}:`,
			error,
		);
	}
};

/**
 * Publish a typing indicator event.
 *
 * Use when a user starts or stops typing in a conversation.
 * Typing events are ephemeral — they do not need persistence.
 */
export const publishTypingEvent = async (
	workspaceId: string,
	userId: string,
	conversationId: string,
	eventType: "typing.start" | "typing.stop",
): Promise<void> => {
	try {
		const client = await getAdminClient();
		await sendAndCleanup(client, typingChannel(workspaceId), {
			type: eventType,
			payload: { userId, conversationId },
			timestamp: new Date().toISOString(),
		});
	} catch (error) {
		console.error(
			`[realtime] publishTypingEvent failed for workspace ${workspaceId}:`,
			error,
		);
	}
};
