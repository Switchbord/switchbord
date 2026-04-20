/**
 * BORD-203: Broadcast subscribe helpers for Supabase Realtime (client-side).
 *
 * subscribeToWorkspace() opens Broadcast channels for a workspace and
 * dispatches incoming events to typed callbacks. Returns an unsubscribe
 * function that removes all channels.
 *
 * CHANNEL STRATEGY:
 * We subscribe to three channels per workspace:
 * - `workspace:{id}:messages`     — message.new, message.updated
 * - `workspace:{id}:conversations` — conversation.updated, conversation.created
 * - `workspace:{id}:typing`        — typing.start, typing.stop
 *
 * Each channel uses `{ broadcast: { self: true } }` so events published
 * by the same user are also received (matches postgres_changes behaviour).
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { RealtimeEventType } from "./types";

// ---------------------------------------------------------------------------
// Callback types
// ---------------------------------------------------------------------------

export interface WorkspaceEventCallbacks {
	/** Called when a new message is created. */
	onMessageNew?: (payload: Record<string, unknown>) => void;
	/** Called when an existing message is updated. */
	onMessageUpdated?: (payload: Record<string, unknown>) => void;
	/** Called when a conversation is updated. */
	onConversationUpdated?: (payload: Record<string, unknown>) => void;
	/** Called when a new conversation is created. */
	onConversationCreated?: (payload: Record<string, unknown>) => void;
	/** Called when a user starts typing. */
	onTypingStart?: (payload: Record<string, unknown>) => void;
	/** Called when a user stops typing. */
	onTypingStop?: (payload: Record<string, unknown>) => void;
}

// ---------------------------------------------------------------------------
// Channel naming (must match broadcast.ts)
// ---------------------------------------------------------------------------

const messagesChannel = (workspaceId: string) =>
	`workspace:${workspaceId}:messages`;
const conversationsChannel = (workspaceId: string) =>
	`workspace:${workspaceId}:conversations`;
const typingChannel = (workspaceId: string) =>
	`workspace:${workspaceId}:typing`;

// ---------------------------------------------------------------------------
// Internal: create a broadcast listener channel
// ---------------------------------------------------------------------------

const createBroadcastChannel = (
	client: SupabaseClient,
	channelName: string,
	onEvent: (event: string, payload: unknown) => void,
): RealtimeChannel => {
	const channel = client.channel(channelName, {
		broadcast: { self: true },
	});

	channel.on("broadcast", { event: "*" }, (message) => {
		const { event: eventName, payload } = message as {
			event: string;
			payload: unknown;
		};
		onEvent(eventName, payload);
	});

	channel.subscribe((status: string) => {
		if (status === "SUBSCRIBED") {
			// Channel is ready
		} else if (status === "CHANNEL_ERROR") {
			console.error(
				`[realtime] Channel error on ${channelName}, will auto-reconnect`,
			);
		} else if (status === "TIMED_OUT") {
			console.warn(
				`[realtime] Channel timed out on ${channelName}, will auto-reconnect`,
			);
		}
	});

	return channel;
};

// ---------------------------------------------------------------------------
// Dispatch a broadcast event to the appropriate callback
// ---------------------------------------------------------------------------

const dispatchEvent = (
	eventType: string,
	payload: unknown,
	callbacks: WorkspaceEventCallbacks,
) => {
	const data = (payload && typeof payload === "object"
		? payload
		: {}) as Record<string, unknown>;

	switch (eventType as RealtimeEventType) {
		case "message.new":
			callbacks.onMessageNew?.(data);
			break;
		case "message.updated":
			callbacks.onMessageUpdated?.(data);
			break;
		case "conversation.updated":
			callbacks.onConversationUpdated?.(data);
			break;
		case "conversation.created":
			callbacks.onConversationCreated?.(data);
			break;
		case "typing.start":
			callbacks.onTypingStart?.(data);
			break;
		case "typing.stop":
			callbacks.onTypingStop?.(data);
			break;
		default:
			// Unknown event type — ignore gracefully
			break;
	}
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Subscribe to all Broadcast channels for a workspace.
 *
 * Returns an unsubscribe function that removes all channels from the
 * Supabase client.
 *
 * Example:
 * ```ts
 * const unsubscribe = subscribeToWorkspace(supabase, workspaceId, {
 *   onMessageNew: (payload) => refreshConversations(),
 *   onConversationUpdated: (payload) => refreshConversations(),
 * });
 *
 * // On unmount:
 * unsubscribe();
 * ```
 */
export const subscribeToWorkspace = (
	client: SupabaseClient,
	workspaceId: string,
	callbacks: WorkspaceEventCallbacks,
): (() => void) => {
	const channels: RealtimeChannel[] = [];

	// Messages channel
	channels.push(
		createBroadcastChannel(
			client,
			messagesChannel(workspaceId),
			(event, payload) => dispatchEvent(event, payload, callbacks),
		),
	);

	// Conversations channel
	channels.push(
		createBroadcastChannel(
			client,
			conversationsChannel(workspaceId),
			(event, payload) => dispatchEvent(event, payload, callbacks),
		),
	);

	// Typing channel
	channels.push(
		createBroadcastChannel(
			client,
			typingChannel(workspaceId),
			(event, payload) => dispatchEvent(event, payload, callbacks),
		),
	);

	// Return cleanup function
	return () => {
		for (const channel of channels) {
			void client.removeChannel(channel);
		}
	};
};
