/**
 * BORD-203: Shared realtime utilities for Supabase Broadcast.
 *
 * Provides helpers for:
 * - Publishing events to workspace-scoped Broadcast channels
 * - Subscribing to workspace-scoped Broadcast channels
 *
 * Channel naming convention: `ws:{workspaceId}`
 * Message shape: `{ event: BroadcastEventType, payload: unknown }`
 *
 * This is an additive layer alongside existing postgres_changes subscriptions.
 * The two run in parallel during migration; postgres_changes will be removed
 * in a later ticket once Broadcast is verified in production.
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "./admin-client";
import type { BroadcastEventType } from "./broadcast-events";

// ---------------------------------------------------------------------------
// Broadcast message shape
// ---------------------------------------------------------------------------

export interface BroadcastMessage {
	readonly event: BroadcastEventType;
	readonly payload: unknown;
}

// ---------------------------------------------------------------------------
// Channel helpers
// ---------------------------------------------------------------------------

/** Build the channel name for a workspace-scoped Broadcast channel. */
export const workspaceChannelName = (workspaceId: string): string =>
	`ws:${workspaceId}`;

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

/**
 * Publish a broadcast event to a workspace-scoped channel.
 *
 * Intended for server-side use (admin client) after write operations.
 * Uses httpSend() (REST-backed broadcast) instead of send() so that the
 * server-side admin client never needs to open a persistent WebSocket
 * connection. send() falls back to REST with a deprecation warning when
 * the channel has no active subscription; httpSend() calls the REST
 * broadcast endpoint directly and avoids that warning entirely.
 *
 * The call is fire-and-forget — broadcast failures are logged but do not
 * propagate, so database writes are never blocked by a realtime hiccup.
 */
export const broadcastEvent = async (
	workspaceId: string,
	event: BroadcastEventType,
	payload: unknown,
): Promise<void> => {
	try {
		const admin: SupabaseClient = createAdminClient();

		const channelName = workspaceChannelName(workspaceId);
		// Use httpSend() — the correct API for server-side broadcast without a
		// persistent WebSocket. send() requires an active subscription and
		// silently degrades to REST with a deprecation warning when called on an
		// unsubscribed channel. httpSend() calls the Supabase Realtime REST
		// broadcast endpoint directly, which is the intended pattern for
		// server-side event publishing.
		const channel = admin.channel(channelName);
		await (
			channel as unknown as Record<
				string,
				(...args: unknown[]) => Promise<unknown>
			>
		).httpSend(event, payload);

		// Remove the channel so we don't leak resources on the server side.
		await admin.removeChannel(channel);
	} catch (error) {
		// Broadcast is best-effort. Log but never throw.
		console.error(
			`[broadcast] Failed to publish ${event} to ws:${workspaceId}:`,
			error,
		);
	}
};

// ---------------------------------------------------------------------------
// Subscribe (client-side)
// ---------------------------------------------------------------------------

export type BroadcastEventHandler = (
	event: BroadcastEventType,
	payload: unknown,
) => void;

/**
 * Subscribe to a workspace-scoped Broadcast channel.
 *
 * Returns the RealtimeChannel so the caller can clean up via
 * `supabase.removeChannel(channel)`.
 */
export const subscribeToWorkspace = (
	client: SupabaseClient,
	workspaceId: string,
	onEvent: BroadcastEventHandler,
): RealtimeChannel => {
	const channelName = workspaceChannelName(workspaceId);

	const channel = client
		.channel(channelName)
		.on(
			"broadcast",
			{ event: "*" },
			(message: { event: string; payload: unknown }) => {
				onEvent(message.event as BroadcastEventType, message.payload);
			},
		)
		.subscribe();

	return channel;
};
