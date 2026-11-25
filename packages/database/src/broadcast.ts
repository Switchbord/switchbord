/**
 * BORD-203: Shared realtime utilities for Supabase Broadcast.
 *
 * Provides helpers for:
 * - Publishing events to workspace-scoped Broadcast channels
 * - Subscribing to workspace-scoped Broadcast channels
 *
 * Channel naming convention (aligned with @repo/realtime subscribe.ts):
 *   workspace:{workspaceId}:messages     — message.new, message_received,
 *                                          message_status_updated, message_classified
 *   workspace:{workspaceId}:conversations — conversation_updated, contact_updated,
 *                                           campaign_updated, template_updated
 *
 * The old `ws:{workspaceId}` single-channel scheme is retired. The server-side
 * publisher now writes directly to the scoped channels so the client subscriber
 * in @repo/realtime receives events without channel-name mismatch.
 *
 * Publisher/subscriber channel alignment:
 *   broadcastEvent()             → packages/database/src/broadcast.ts  (server)
 *   subscribeToWorkspace()       → packages/realtime/src/subscribe.ts   (client)
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "./admin-client";
import type { BroadcastEventType } from "./broadcast-events";
import {
	CAMPAIGN_UPDATED,
	CONNECTOR_DRAFT_RUN_COMPLETED,
	CONNECTOR_DRAFT_RUN_FAILED,
	CONNECTOR_DRAFT_RUN_STARTED,
	CONTACT_UPDATED,
	CONVERSATION_UPDATED,
	MESSAGE_CLASSIFIED,
	MESSAGE_RECEIVED,
	MESSAGE_STATUS_UPDATED,
	TEMPLATE_UPDATED,
} from "./broadcast-events";
import {
	relayBroadcastEvent,
	resolveServerRealtimeBackend,
} from "./realtime-relay";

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

/**
 * Return the canonical broadcast channel name for a given event type.
 *
 * Message-domain events go to the :messages channel; everything else
 * (conversation metadata, contacts, campaigns, templates) goes to the
 * :conversations channel. This matches the subscriber layout in
 * packages/realtime/src/subscribe.ts.
 */
export const workspaceChannelNameForEvent = (
	workspaceId: string,
	event: BroadcastEventType,
): string => {
	const messageEvents: readonly BroadcastEventType[] = [
		MESSAGE_RECEIVED,
		MESSAGE_STATUS_UPDATED,
		MESSAGE_CLASSIFIED,
	];
	const suffix = messageEvents.includes(event) ? "messages" : "conversations";
	return `workspace:${workspaceId}:${suffix}`;
};

/**
 * @deprecated Use workspaceChannelNameForEvent. Kept for external callers
 * that import this symbol; will be removed in Phase 2.
 */
export const workspaceChannelName = (workspaceId: string): string =>
	`workspace:${workspaceId}:conversations`;

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

/**
 * Publish a broadcast event to the appropriate workspace-scoped channel.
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
	// BORD-1102 (ADR RT §4.4): REALTIME_BACKEND unset or `supabase` skips this
	// block, so the Supabase broadcast below runs exactly as before. `both`
	// adds the AppSync relay flush; `appsync` replaces the Supabase broadcast.
	// The relay hook never throws and never awaits AWS work.
	const realtimeBackend = resolveServerRealtimeBackend();
	if (realtimeBackend !== "supabase") {
		await relayBroadcastEvent(workspaceId, event, payload);
		if (realtimeBackend === "appsync") return;
	}
	try {
		const admin: SupabaseClient = createAdminClient();

		const channelName = workspaceChannelNameForEvent(workspaceId, event);
		// Use httpSend() — the correct API for server-side broadcast without a
		// persistent WebSocket. send() requires an active subscription and
		// silently degrades to REST with a deprecation warning when called on an
		// unsubscribed channel. httpSend() calls the Supabase Realtime REST
		// broadcast endpoint directly, which is the intended pattern for
		// server-side event publishing.
		const channel = admin.channel(channelName, {
			config: { private: true },
			// biome-ignore lint/suspicious/noExplicitAny: Supabase Realtime channel options type mismatch
		} as any);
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
			`[broadcast] Failed to publish ${event} to workspace channel:`,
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
 * @deprecated Use subscribeToWorkspace from @repo/realtime instead, which
 * subscribes to the correctly scoped :messages/:conversations/:typing channels.
 * This function is retained for callers that import from @repo/database directly
 * and will be removed in Phase 2 of BORD-203.
 *
 * Returns the RealtimeChannel so the caller can clean up via
 * `supabase.removeChannel(channel)`.
 */
export const subscribeToWorkspace = (
	client: SupabaseClient,
	workspaceId: string,
	onEvent: BroadcastEventHandler,
): RealtimeChannel => {
	// Listen on the conversations channel for backward compatibility.
	// The caller should migrate to @repo/realtime subscribeToWorkspace which
	// covers both :messages and :conversations channels.
	const channelName = `workspace:${workspaceId}:conversations`;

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

// Re-export event constants for convenience so callers can import from
// a single location without pulling in broadcast-events.ts separately.
export {
	CAMPAIGN_UPDATED,
	CONNECTOR_DRAFT_RUN_COMPLETED,
	CONNECTOR_DRAFT_RUN_FAILED,
	CONNECTOR_DRAFT_RUN_STARTED,
	CONTACT_UPDATED,
	CONVERSATION_UPDATED,
	MESSAGE_CLASSIFIED,
	MESSAGE_RECEIVED,
	MESSAGE_STATUS_UPDATED,
	TEMPLATE_UPDATED,
};
