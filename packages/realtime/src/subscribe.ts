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
 *
 * BORD-551: Channels are created with `config: { private: true }` which
 * requires the realtime websocket to carry an authenticated JWT. The
 * @supabase/ssr browser client populates the session asynchronously, so
 * subscribing before `auth.getSession()` resolves causes a CHANNEL_ERROR
 * because the RLS policy in
 * `supabase/migrations/20260511000000_realtime_broadcast_workspace_rls.sql`
 * evaluates the topic against `app.has_workspace_access()` with no JWT
 * subject and denies. We avoid that race by:
 *   1. awaiting the session before the first .subscribe() call;
 *   2. forwarding the access token to `supabase.realtime.setAuth(jwt)`
 *      so the websocket carries it; and
 *   3. listening for `auth.onAuthStateChange` to refresh the realtime
 *      auth when the session rotates (TOKEN_REFRESHED).
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import {
	CONNECTOR_DRAFT_RUN_COMPLETED,
	CONNECTOR_DRAFT_RUN_FAILED,
	CONNECTOR_DRAFT_RUN_STARTED,
	CONVERSATION_CREATED,
	CONVERSATION_UPDATED,
	CONVERSATION_UPDATED_DB,
	MESSAGE_CLASSIFIED,
	MESSAGE_NEW,
	MESSAGE_RECEIVED,
	MESSAGE_STATUS_UPDATED,
	MESSAGE_UPDATED,
	TYPING_START,
	TYPING_STOP,
} from "./types";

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
	/**
	 * BORD-738/BORD-909: Called when a GB-Agent connector draft run starts or
	 * reaches a terminal state (completed/failed). Lets the inbox show the same
	 * pulsing Draft-with-me affordance for worker/proactive runs and retire it
	 * immediately on completion/failure.
	 */
	onConnectorDraftRunOutcome?: (payload: Record<string, unknown>) => void;
	/**
	 * BORD-1102 (realtime v2 only): a message draft of a conversation changed
	 * (`{conversationId, draftId}`). Without it, v2 reports the change through
	 * `onConversationUpdated`. The legacy Supabase subscribe never calls it.
	 */
	onDraftChanged?: (payload: Record<string, unknown>) => void;
	/**
	 * BORD: Called whenever a channel's subscribe status changes. Lets the
	 * host surface connection health (e.g. a "reconnecting…" banner) instead
	 * of silently appearing live while the socket is dead. `status` is the
	 * Supabase subscribe status string (SUBSCRIBED / CHANNEL_ERROR /
	 * TIMED_OUT / CLOSED). `channel` is the channel name that changed.
	 */
	onConnectionStatus?: (status: string, channel: string) => void;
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

/**
 * Names of the channels `subscribeToWorkspace` opens, as passed to
 * `onConnectionStatus(status, channel)`.
 */
export const workspaceChannelNames = (workspaceId: string) => ({
	messages: messagesChannel(workspaceId),
	conversations: conversationsChannel(workspaceId),
	typing: typingChannel(workspaceId),
});

// ---------------------------------------------------------------------------
// Internal: ensure realtime carries an authenticated JWT before subscribing
// ---------------------------------------------------------------------------

interface RealtimeAuthCarrier {
	setAuth: (token: string | null) => void;
}

const ensureRealtimeAuth = async (client: SupabaseClient): Promise<void> => {
	try {
		const { data } = await client.auth.getSession();
		const token = data.session?.access_token ?? null;
		const realtime = (client as unknown as { realtime: RealtimeAuthCarrier })
			.realtime;
		if (realtime && typeof realtime.setAuth === "function") {
			realtime.setAuth(token);
		}
	} catch {
		// Defensive: if the session call fails, leave realtime auth as-is.
		// The channel will still try to subscribe; postgres_changes is the
		// safety net for inbound events.
	}
};

// ---------------------------------------------------------------------------
// Internal: create a broadcast listener channel
// ---------------------------------------------------------------------------

const createBroadcastChannel = (
	client: SupabaseClient,
	channelName: string,
	onEvent: (event: string, payload: unknown) => void,
	onStatus?: (status: string, channel: string) => void,
): RealtimeChannel => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const channel = client.channel(channelName, {
		config: {
			broadcast: { self: true },
			private: true,
		},
		// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
	} as any);

	channel.on("broadcast", { event: "*" }, (message) => {
		const msg = message as { event?: string; payload?: unknown };
		if (msg.event) {
			onEvent(msg.event, msg.payload);
		}
	});

	channel.subscribe((status: string) => {
		if (status === "CHANNEL_ERROR") {
			console.error(`[realtime] Channel ${channelName} error`);
		}
		// Surface every status transition (SUBSCRIBED / CHANNEL_ERROR /
		// TIMED_OUT / CLOSED) so the host can track connection health and
		// drive a reconnect + catch-up refetch instead of silently going stale.
		onStatus?.(status, channelName);
	});

	return channel;
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Subscribe to all real-time events for a workspace.
 * Returns an object with an `unsubscribe` function that removes all channels.
 *
 * BORD-551: this fn is intentionally NOT async at the call-site so existing
 * useEffect hooks don't have to change shape. We kick off the auth carrier
 * priming asynchronously and call channel.subscribe() once it resolves.
 * Channels created via supabase.channel() before auth is set will reuse
 * the same websocket connection that just got the new auth token, so the
 * subscribe handshake carries the JWT and the RLS policy succeeds.
 */
export function subscribeToWorkspace(
	client: SupabaseClient,
	workspaceId: string,
	callbacks: WorkspaceEventCallbacks,
): { unsubscribe: () => void; reconnect: () => void } {
	const channels: RealtimeChannel[] = [];

	const openChannels = () => {
		// Messages channel
		channels.push(
			createBroadcastChannel(
				client,
				messagesChannel(workspaceId),
				(event, payload) => {
					if (
						(event === "MESSAGE_NEW" ||
							event === MESSAGE_NEW ||
							event === MESSAGE_RECEIVED) &&
						callbacks.onMessageNew
					) {
						callbacks.onMessageNew(payload as Record<string, unknown>);
					} else if (
						(event === "MESSAGE_UPDATED" ||
							event === MESSAGE_UPDATED ||
							event === MESSAGE_STATUS_UPDATED ||
							event === MESSAGE_CLASSIFIED ||
							event === "message_classified") &&
						callbacks.onMessageUpdated
					) {
						callbacks.onMessageUpdated(payload as Record<string, unknown>);
					}
				},
				callbacks.onConnectionStatus,
			),
		);

		// Conversations channel
		channels.push(
			createBroadcastChannel(
				client,
				conversationsChannel(workspaceId),
				(event, payload) => {
					if (
						(event === "CONVERSATION_UPDATED" ||
							event === CONVERSATION_UPDATED ||
							event === CONVERSATION_UPDATED_DB) &&
						callbacks.onConversationUpdated
					) {
						callbacks.onConversationUpdated(payload as Record<string, unknown>);
					} else if (
						(event === "CONVERSATION_CREATED" ||
							event === CONVERSATION_CREATED) &&
						callbacks.onConversationCreated
					) {
						callbacks.onConversationCreated(payload as Record<string, unknown>);
					} else if (
						(event === CONNECTOR_DRAFT_RUN_STARTED ||
							event === CONNECTOR_DRAFT_RUN_COMPLETED ||
							event === CONNECTOR_DRAFT_RUN_FAILED) &&
						callbacks.onConnectorDraftRunOutcome
					) {
						callbacks.onConnectorDraftRunOutcome(
							payload as Record<string, unknown>,
						);
					}
				},
				callbacks.onConnectionStatus,
			),
		);

		// Typing channel
		channels.push(
			createBroadcastChannel(
				client,
				typingChannel(workspaceId),
				(event, payload) => {
					if (
						(event === "TYPING_START" || event === TYPING_START) &&
						callbacks.onTypingStart
					) {
						callbacks.onTypingStart(payload as Record<string, unknown>);
					} else if (
						(event === "TYPING_STOP" || event === TYPING_STOP) &&
						callbacks.onTypingStop
					) {
						callbacks.onTypingStop(payload as Record<string, unknown>);
					}
				},
				callbacks.onConnectionStatus,
			),
		);
	};

	// Prime the realtime websocket with the current access token, then open
	// the channels. If the session is already loaded this resolves on the
	// next microtask; if it isn't, we wait the few ms it takes the
	// @supabase/ssr browser client to populate it from cookies.
	let cancelled = false;
	void ensureRealtimeAuth(client).then(() => {
		if (cancelled) return;
		openChannels();
	});

	// Refresh the realtime auth on every TOKEN_REFRESHED so long-lived inbox
	// sessions don't drop their broadcast connection when the JWT rotates.
	// onAuthStateChange returns a subscription with .unsubscribe().
	const authSub = client.auth.onAuthStateChange((event, session) => {
		if (event !== "TOKEN_REFRESHED" && event !== "SIGNED_IN") return;
		const token = session?.access_token ?? null;
		const realtime = (client as unknown as { realtime: RealtimeAuthCarrier })
			.realtime;
		if (realtime && typeof realtime.setAuth === "function") {
			realtime.setAuth(token);
		}
	});

	return {
		unsubscribe: () => {
			cancelled = true;
			authSub.data.subscription.unsubscribe();
			for (const ch of channels) {
				client.removeChannel(ch);
			}
		},
		// BORD: force a fresh connection + channel re-subscribe. Used by the
		// keepalive when the tab wakes from sleep/background and the websocket
		// died silently. Tears down the current channels, re-primes the
		// realtime auth, kicks the socket, and re-opens the channels. Safe to
		// call repeatedly; a no-op-ish reconnect just rebuilds healthy channels.
		reconnect: () => {
			if (cancelled) return;
			// Drop the existing channels so we don't leak duplicates.
			while (channels.length > 0) {
				const ch = channels.pop();
				if (ch) client.removeChannel(ch);
			}
			void ensureRealtimeAuth(client).then(() => {
				if (cancelled) return;
				// Kick the underlying socket if it's not already open. Supabase's
				// own backoff will also retry, but an explicit connect() shortens
				// the wake-from-sleep gap. `connect()` is a no-op when connected.
				const realtime = (
					client as unknown as {
						realtime?: { connect?: () => void; isConnected?: () => boolean };
					}
				).realtime;
				try {
					if (
						realtime &&
						typeof realtime.connect === "function" &&
						!(typeof realtime.isConnected === "function"
							? realtime.isConnected()
							: false)
					) {
						realtime.connect();
					}
				} catch {
					// Defensive: never let a connect() throw break the reconnect.
				}
				openChannels();
			});
		},
	};
}

// ---------------------------------------------------------------------------
// Legacy-compatible generic subscriber (matches @repo/database broadcast API)
// ---------------------------------------------------------------------------

/**
 * Subscribe to all workspace broadcast events with a generic handler.
 *
 * This is a client-safe alternative to importing subscribeToWorkspace from
 * @repo/database, which pulls in pg (Node.js native modules) into the
 * browser bundle. This version uses only @supabase/supabase-js.
 *
 * Subscribes to both the :messages and :conversations channels so all
 * workspace events are captured regardless of domain. Useful for callers
 * that need a single flat event stream rather than per-domain callbacks.
 *
 * @param client  Browser Supabase client
 * @param workspaceId  Workspace to listen on
 * @param onEvent  Called with every broadcast event
 * @returns  RealtimeChannel (use supabase.removeChannel() to clean up)
 *
 * @deprecated For new code, prefer subscribeToWorkspace() which provides
 * typed per-domain callbacks and correct :messages/:conversations/:typing
 * channel separation. This function subscribes only to the :conversations
 * channel for backward compatibility. Migrate callers and remove in Phase 2.
 */
export const subscribeToWorkspaceGeneric = (
	client: SupabaseClient,
	workspaceId: string,
	onEvent: (event: string, payload: unknown) => void,
): RealtimeChannel => {
	// We only subscribe to the :conversations channel here. Callers that need
	// message events too should migrate to subscribeToWorkspace() which opens
	// the full :messages/:conversations/:typing set.
	const channelName = `workspace:${workspaceId}:conversations`;
	const channel = client
		.channel(channelName)
		.on(
			"broadcast",
			{ event: "*" },
			(message: { event: string; payload: unknown }) => {
				onEvent(message.event, message.payload);
			},
		)
		.subscribe();
	return channel;
};
