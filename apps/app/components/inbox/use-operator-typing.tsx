// BORD-347: operator-typing broadcast hook.
//
// When an operator has a conversation open and begins typing, we broadcast an
// ephemeral "typing" event to a conversation-scoped channel so other operators
// viewing the same conversation can show "Alex is typing…". No DB writes.
//
// Scale notes:
//   * Channel is established only when the conversation is OPEN and torn
//     down on close/unmount. Never per-contact.
//   * Broadcast events are ephemeral — no storage cost, no fan-out beyond
//     currently-subscribed operators.
//   * Customer→us typing is NOT supported: Meta Cloud API v25 does not emit
//     inbound typing webhooks. We intentionally do NOT fake this.
//
// BORD-1101 (FE-12): the list of remote typers lives in a small external
// store owned by this hook, NOT in React state of the host. Only the leaf
// <OperatorTypingIndicator> subscribes to it, so the 6k-line InboxWorkspace
// root no longer re-renders once per second while a conversation is open
// (the old prune interval called setTypers(new array) every tick), nor on
// every remote typing broadcast. The prune timer runs only while somebody is
// typing, and the snapshot changes only when the set of typers changes.

"use client";

import { createBrowserSupabaseClient } from "@repo/auth/client";
import type { RealtimeChannel } from "@supabase/supabase-js";
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { TypingIndicator } from "./typing-indicator";

const TYPING_EVENT = "typing";
// BORD-740: while the Draft-with-me panel is active we broadcast an
// "agent-thinking" presence signal on the SAME conversation channel so other
// operators see the conversation is being actively worked. We NEVER broadcast
// the private reasoning/trace content — only the ephemeral presence signal.
const AGENT_THINKING_EVENT = "agent-thinking";
const TYPING_IDLE_MS = 3_000;
const TYPING_DEBOUNCE_MS = 1_500;
const TYPING_PRUNE_INTERVAL_MS = 1_000;

export interface OperatorTypingPayload {
	readonly operatorId: string;
	readonly operatorName: string;
	readonly startedAt: number;
}

/**
 * Debounce calculator — exported for unit tests. Returns true if a new
 * broadcast should fire given the current time and the time of the last
 * broadcast.
 */
export const shouldBroadcastTyping = (
	now: number,
	lastBroadcastAt: number | null,
	debounceMs: number = TYPING_DEBOUNCE_MS,
): boolean => {
	if (lastBroadcastAt == null) return true;
	return now - lastBroadcastAt >= debounceMs;
};

/**
 * Prune expired typers from a map given the cutoff.
 */
export const pruneExpiredTypers = <T extends { startedAt: number }>(
	typers: ReadonlyMap<string, T>,
	now: number,
	windowMs: number = TYPING_IDLE_MS,
): Map<string, T> => {
	const next = new Map<string, T>();
	for (const [k, v] of typers) {
		if (now - v.startedAt < windowMs) next.set(k, v);
	}
	return next;
};

const EMPTY_TYPERS: readonly OperatorTypingPayload[] = [];

/**
 * External store for the remote typers of one conversation channel.
 * `getSnapshot` returns a stable array that only changes when an operator
 * starts typing, stops typing (expires) or changes display name — a repeat
 * broadcast from an operator already shown only refreshes its expiry.
 */
export interface OperatorTypersStore {
	readonly subscribe: (listener: () => void) => () => void;
	readonly getSnapshot: () => readonly OperatorTypingPayload[];
}

interface MutableOperatorTypersStore extends OperatorTypersStore {
	readonly upsert: (payload: OperatorTypingPayload) => void;
	/** Drops expired typers; returns how many are still active. */
	readonly prune: (now: number) => number;
	readonly clear: () => void;
}

export const createOperatorTypersStore = (): MutableOperatorTypersStore => {
	let typers = new Map<string, OperatorTypingPayload>();
	let snapshot: readonly OperatorTypingPayload[] = EMPTY_TYPERS;
	const listeners = new Set<() => void>();
	const publish = () => {
		snapshot = typers.size === 0 ? EMPTY_TYPERS : Array.from(typers.values());
		for (const listener of listeners) listener();
	};
	return {
		subscribe: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getSnapshot: () => snapshot,
		upsert: (payload) => {
			const previous = typers.get(payload.operatorId);
			typers.set(payload.operatorId, payload);
			if (!previous || previous.operatorName !== payload.operatorName) {
				publish();
			}
		},
		prune: (now) => {
			const next = pruneExpiredTypers(typers, now);
			if (next.size !== typers.size) {
				typers = next;
				publish();
			}
			return typers.size;
		},
		clear: () => {
			if (typers.size === 0) return;
			typers = new Map();
			publish();
		},
	};
};

const getServerTypersSnapshot = () => EMPTY_TYPERS;

/** Subscribe a leaf component to a conversation's remote typers. */
export const useOperatorTypers = (
	store: OperatorTypersStore,
): readonly OperatorTypingPayload[] =>
	useSyncExternalStore(
		store.subscribe,
		store.getSnapshot,
		getServerTypersSnapshot,
	);

/** Leaf "Alex is typing…" pill; the only component that re-renders on typing. */
export const OperatorTypingIndicator = ({
	store,
	className,
}: {
	readonly store: OperatorTypersStore;
	readonly className?: string;
}) => {
	const typers = useOperatorTypers(store);
	if (typers.length === 0) return null;
	return <TypingIndicator className={className} typers={typers} />;
};

interface UseOperatorTypingOptions {
	readonly conversationId: string | null;
	readonly self: { readonly id: string; readonly name: string } | null;
}

/**
 * Hook: subscribe to the conversation's broadcast channel; expose
 *  - `typersStore`: OTHER operators currently typing (self filtered out);
 *    render it with <OperatorTypingIndicator store={typersStore} />
 *  - `notifyTyping()`: throttled broadcast to call on composer keypress
 */
export const useOperatorTyping = ({
	conversationId,
	self,
}: UseOperatorTypingOptions) => {
	const [typersStore] = useState(createOperatorTypersStore);
	const channelRef = useRef<RealtimeChannel | null>(null);
	const lastBroadcastRef = useRef<number | null>(null);

	useEffect(() => {
		if (!conversationId) return;
		let cancelled = false;
		let pruneTimer: ReturnType<typeof setInterval> | null = null;
		const stopPruning = () => {
			if (pruneTimer !== null) {
				clearInterval(pruneTimer);
				pruneTimer = null;
			}
		};
		const supabase = createBrowserSupabaseClient();
		const channel = supabase.channel(`conversation:${conversationId}`, {
			config: { broadcast: { self: false } },
		});
		channel.on(
			"broadcast",
			{ event: TYPING_EVENT },
			(msg: { payload?: unknown }) => {
				const payload = msg.payload as OperatorTypingPayload | undefined;
				if (!payload || typeof payload.operatorId !== "string") return;
				if (self && payload.operatorId === self.id) return;
				if (cancelled) return;
				typersStore.upsert(payload);
				// Prune only while somebody is typing; stops itself when empty.
				if (pruneTimer === null) {
					pruneTimer = setInterval(() => {
						if (cancelled || typersStore.prune(Date.now()) === 0) {
							stopPruning();
						}
					}, TYPING_PRUNE_INTERVAL_MS);
				}
			},
		);
		void channel.subscribe();
		channelRef.current = channel;

		return () => {
			cancelled = true;
			stopPruning();
			if (channelRef.current) {
				void supabase.removeChannel(channelRef.current);
				channelRef.current = null;
			}
			lastBroadcastRef.current = null;
			typersStore.clear();
		};
		// BORD-350: depend on primitive id/name, not the `self` object, so a
		// parent re-render that creates a fresh `{id, name}` literal doesn't
		// tear down and rebuild this subscription on every render (React #185
		// infinite-update loop). Operator identity is stable within a session.
	}, [conversationId, self?.id, self?.name, typersStore]);

	const notifyTyping = useCallback(() => {
		if (!self || !channelRef.current) return;
		const now = Date.now();
		if (!shouldBroadcastTyping(now, lastBroadcastRef.current)) return;
		lastBroadcastRef.current = now;
		const payload: OperatorTypingPayload = {
			operatorId: self.id,
			operatorName: self.name,
			startedAt: now,
		};
		void channelRef.current.send({
			type: "broadcast",
			event: TYPING_EVENT,
			payload,
		});
	}, [self?.id, self?.name]);

	// BORD-740: broadcast an ephemeral "agent-thinking" presence signal while the
	// Draft-with-me panel is active. Reuses the conversation broadcast channel
	// and the SAME debounce as typing. The payload carries ONLY operator identity
	// + an `active` flag + timestamp — never the private reasoning/trace text.
	const lastAgentThinkingRef = useRef<number | null>(null);
	const notifyAgentThinking = useCallback(
		(active: boolean) => {
			if (!self || !channelRef.current) return;
			const now = Date.now();
			// `active:false` (panel closed) always fires so others clear the signal
			// promptly; active pings are debounced to avoid flooding.
			if (active && !shouldBroadcastTyping(now, lastAgentThinkingRef.current)) {
				return;
			}
			lastAgentThinkingRef.current = active ? now : null;
			void channelRef.current.send({
				type: "broadcast",
				event: AGENT_THINKING_EVENT,
				payload: {
					operatorId: self.id,
					operatorName: self.name,
					active,
					startedAt: now,
				},
			});
		},
		[self?.id, self?.name],
	);

	return { typersStore, notifyTyping, notifyAgentThinking };
};
