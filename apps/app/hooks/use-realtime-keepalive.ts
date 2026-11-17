"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";

// ─────────────────────────────────────────────────────────────────────────────
// useRealtimeKeepalive
//
// Keeps the inbox's Supabase Realtime connection healthy across tab
// background/sleep/wake and network blips, so inbound messages never silently
// stop flowing (the "app looks down until I ctrl-shift-r" problem).
//
// Backgrounded tabs throttle timers and the OS suspends sockets, so the
// realtime websocket can die without the app noticing — the UI keeps showing
// the last state and appears live while no events arrive. This hook:
//
//   1. WAKE TRIGGERS — on `visibilitychange → visible`, window `focus`, and
//      `online`, it (a) reconnects the realtime socket + channels if they're
//      not healthy, and (b) ALWAYS runs a catch-up refetch, because a slept
//      tab has almost certainly missed events even if the socket survived.
//   2. HEARTBEAT CHECK — while the tab is VISIBLE, a periodic timer verifies
//      the socket reports connected. If not, it reconnects + refetches. This
//      is the guarantee that the connection doesn't quietly stay dead.
//   3. OFFLINE — on `offline` it flips status so the UI can show a banner
//      instead of pretending to be live.
//
// It surfaces a `connectionStatus` so the host can render a non-silent
// "Reconnecting…" / "Offline" banner. The host supplies:
//   - `getClient()`   → the (singleton) browser Supabase client.
//   - `reconnect()`   → re-open the workspace broadcast channels (from
//                       subscribeToWorkspace().reconnect).
//   - `onReconnected()` → catch-up refetch of conversations + selected thread.
//   - `onConnectionStatusChange` (optional) → mirror channel SUBSCRIBED/ERROR.
//
// BORD-1101 (FE-11): `wakeRecovery: "when_unhealthy"` (opt-in; the host wires
// it to NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY) skips the wake-triggered
// reconnect + catch-up refetch when the socket still reports connected, no
// channel error was reported since the last recovery, and the tab was hidden
// for less than `wakeCatchupHiddenMs` (a plain window focus never hides the
// tab). Default "always" keeps the previous behaviour: every focus /
// visibilitychange re-joins all channels and refetches the list.
// ─────────────────────────────────────────────────────────────────────────────

export type RealtimeConnectionStatus =
	| "connected"
	| "connecting"
	| "reconnecting"
	| "offline";

const DEFAULT_HEARTBEAT_MS = 20_000;
// Don't hammer reconnect: collapse bursts of wake events (visibility + focus +
// online often fire together) into at most one reconnect attempt per window.
const RECONNECT_DEBOUNCE_MS = 1_500;
// "when_unhealthy" wake policy: a tab hidden longer than this always catches up.
export const DEFAULT_WAKE_CATCHUP_HIDDEN_MS = 60_000;

// Our own reconnect() removes channels, which reports CLOSED for each of them
// (realtime-js leave → close). Ignore CLOSED this long after a recovery.
const OWN_TEARDOWN_CLOSED_GRACE_MS = 15_000;

export type RealtimeWakeRecovery = "always" | "when_unhealthy";

interface UseRealtimeKeepaliveInput {
	readonly enabled: boolean;
	// Returns the browser Supabase client, or null before it's ready.
	readonly getClient: () => SupabaseClient | null;
	// Re-open the workspace broadcast channels (subscribeToWorkspace().reconnect).
	readonly reconnect: () => void;
	// Catch-up refetch after a (re)connection — pull anything missed while away.
	readonly onReconnected: () => void;
	readonly heartbeatMs?: number;
	readonly wakeRecovery?: RealtimeWakeRecovery;
	readonly wakeCatchupHiddenMs?: number;
}

const isClientConnected = (client: SupabaseClient | null): boolean => {
	if (!client) return false;
	try {
		const realtime = (
			client as unknown as {
				realtime?: { isConnected?: () => boolean };
			}
		).realtime;
		if (realtime && typeof realtime.isConnected === "function") {
			return realtime.isConnected();
		}
	} catch {
		// Defensive: treat an inspection failure as "unknown / assume connected"
		// so we don't reconnect-loop on a client shape we can't read.
		return true;
	}
	// No isConnected() available → can't prove it's dead; assume healthy.
	return true;
};

export const useRealtimeKeepalive = ({
	enabled,
	getClient,
	reconnect,
	onReconnected,
	heartbeatMs = DEFAULT_HEARTBEAT_MS,
	wakeRecovery = "always",
	wakeCatchupHiddenMs = DEFAULT_WAKE_CATCHUP_HIDDEN_MS,
}: UseRealtimeKeepaliveInput): {
	connectionStatus: RealtimeConnectionStatus;
	/** Record a channel error/close so the next wake always recovers. */
	noteChannelDegraded: (status: string) => void;
} => {
	const [connectionStatus, setConnectionStatus] =
		useState<RealtimeConnectionStatus>("connected");

	// Callbacks via refs so the effect runs once (keyed on enabled/heartbeat)
	// and never re-binds listeners when the host re-renders with new closures.
	const getClientRef = useRef(getClient);
	const reconnectRef = useRef(reconnect);
	const onReconnectedRef = useRef(onReconnected);
	getClientRef.current = getClient;
	reconnectRef.current = reconnect;
	onReconnectedRef.current = onReconnected;
	const wakeRecoveryRef = useRef(wakeRecovery);
	const wakeCatchupHiddenMsRef = useRef(wakeCatchupHiddenMs);
	wakeRecoveryRef.current = wakeRecovery;
	wakeCatchupHiddenMsRef.current = wakeCatchupHiddenMs;

	const lastReconnectAtRef = useRef(0);
	// When the tab went hidden (null while visible) and whether a channel
	// error/close was reported since the last recovery.
	const hiddenSinceRef = useRef<number | null>(null);
	const degradedSinceRecoverRef = useRef(false);
	const noteChannelDegraded = useCallback((status: string) => {
		if (
			status === "CLOSED" &&
			Date.now() - lastReconnectAtRef.current < OWN_TEARDOWN_CLOSED_GRACE_MS
		) {
			return;
		}
		degradedSinceRecoverRef.current = true;
	}, []);

	// Force a reconnect + catch-up refetch, debounced so a burst of wake events
	// doesn't fire several reconnects back to back.
	const forceRecover = useCallback((reason: "wake" | "heartbeat") => {
		const now = Date.now();
		if (now - lastReconnectAtRef.current < RECONNECT_DEBOUNCE_MS) {
			return;
		}
		lastReconnectAtRef.current = now;
		degradedSinceRecoverRef.current = false;
		setConnectionStatus("reconnecting");
		try {
			reconnectRef.current();
		} catch {
			// Never let a reconnect throw escape the listener.
		}
		try {
			// Always catch up: even if the socket technically survived, a
			// backgrounded tab throttles delivery and can miss broadcasts.
			onReconnectedRef.current();
		} catch {
			// Defensive.
		}
		// Optimistically settle back to connected shortly after; the heartbeat
		// will correct it to reconnecting again if the socket is still down.
		void reason;
	}, []);

	useEffect(() => {
		if (!enabled) return undefined;
		if (typeof window === "undefined" || typeof document === "undefined") {
			return undefined;
		}

		const syncStatusFromClient = () => {
			if (typeof navigator !== "undefined" && navigator.onLine === false) {
				setConnectionStatus("offline");
				return;
			}
			const connected = isClientConnected(getClientRef.current());
			setConnectionStatus(connected ? "connected" : "reconnecting");
		};

		const handleWake = () => {
			if (document.hidden) {
				hiddenSinceRef.current ??= Date.now();
				return;
			}
			const hiddenForMs =
				hiddenSinceRef.current === null
					? 0
					: Date.now() - hiddenSinceRef.current;
			hiddenSinceRef.current = null;
			if (typeof navigator !== "undefined" && navigator.onLine === false) {
				setConnectionStatus("offline");
				return;
			}
			if (
				wakeRecoveryRef.current === "when_unhealthy" &&
				hiddenForMs < wakeCatchupHiddenMsRef.current &&
				!degradedSinceRecoverRef.current &&
				isClientConnected(getClientRef.current())
			) {
				// Healthy socket and only a brief absence: broadcasts kept
				// flowing, so there is nothing to re-join or catch up on.
				return;
			}
			// A tab returning to the foreground always recovers: reconnect if
			// needed + catch-up refetch. forceRecover is debounced.
			forceRecover("wake");
			// Re-sync the displayed status on the next tick once the socket has
			// had a moment to report.
			window.setTimeout(syncStatusFromClient, 1_200);
		};

		const handleOnline = () => {
			forceRecover("wake");
			window.setTimeout(syncStatusFromClient, 1_200);
		};

		const handleOffline = () => {
			setConnectionStatus("offline");
		};

		const heartbeat = () => {
			if (document.hidden) return;
			if (typeof navigator !== "undefined" && navigator.onLine === false) {
				setConnectionStatus("offline");
				return;
			}
			if (!isClientConnected(getClientRef.current())) {
				// Socket reports down while we're visible → recover.
				forceRecover("heartbeat");
				return;
			}
			setConnectionStatus("connected");
		};

		document.addEventListener("visibilitychange", handleWake);
		window.addEventListener("focus", handleWake);
		window.addEventListener("online", handleOnline);
		window.addEventListener("offline", handleOffline);
		const interval = window.setInterval(heartbeat, heartbeatMs);

		// Initial sync so the banner reflects reality on mount.
		syncStatusFromClient();

		return () => {
			document.removeEventListener("visibilitychange", handleWake);
			window.removeEventListener("focus", handleWake);
			window.removeEventListener("online", handleOnline);
			window.removeEventListener("offline", handleOffline);
			window.clearInterval(interval);
		};
	}, [enabled, forceRecover, heartbeatMs]);

	return { connectionStatus, noteChannelDegraded };
};
