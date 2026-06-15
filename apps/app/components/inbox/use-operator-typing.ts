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

"use client";

import { createBrowserSupabaseClient } from "@repo/auth/client";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";

const TYPING_EVENT = "typing";
// BORD-740: while the Draft-with-me panel is active we broadcast an
// "agent-thinking" presence signal on the SAME conversation channel so other
// operators see the conversation is being actively worked. We NEVER broadcast
// the private reasoning/trace content — only the ephemeral presence signal.
const AGENT_THINKING_EVENT = "agent-thinking";
const TYPING_IDLE_MS = 3_000;
const TYPING_DEBOUNCE_MS = 1_500;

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

interface UseOperatorTypingOptions {
	readonly conversationId: string | null;
	readonly self: { readonly id: string; readonly name: string } | null;
}

/**
 * Hook: subscribe to the conversation's broadcast channel; expose
 *  - `typers`: list of OTHER operators currently typing (self filtered out)
 *  - `notifyTyping()`: throttled broadcast to call on composer keypress
 */
export const useOperatorTyping = ({
	conversationId,
	self,
}: UseOperatorTypingOptions) => {
	const [typers, setTypers] = useState<OperatorTypingPayload[]>([]);
	const channelRef = useRef<RealtimeChannel | null>(null);
	const lastBroadcastRef = useRef<number | null>(null);
	const typersRef = useRef<Map<string, OperatorTypingPayload>>(new Map());
	const pruneTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

	useEffect(() => {
		if (!conversationId) return;
		let cancelled = false;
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
				typersRef.current.set(payload.operatorId, payload);
				setTypers(Array.from(typersRef.current.values()));
			},
		);
		void channel.subscribe();
		channelRef.current = channel;

		pruneTimerRef.current = setInterval(() => {
			typersRef.current = pruneExpiredTypers(typersRef.current, Date.now());
			if (!cancelled) {
				setTypers(Array.from(typersRef.current.values()));
			}
		}, 1_000);

		return () => {
			cancelled = true;
			if (pruneTimerRef.current) clearInterval(pruneTimerRef.current);
			if (channelRef.current) {
				void supabase.removeChannel(channelRef.current);
				channelRef.current = null;
			}
			typersRef.current = new Map();
			lastBroadcastRef.current = null;
			setTypers([]);
		};
		// BORD-350: depend on primitive id/name, not the `self` object, so a
		// parent re-render that creates a fresh `{id, name}` literal doesn't
		// tear down and rebuild this subscription on every render (React #185
		// infinite-update loop). Operator identity is stable within a session.
	}, [conversationId, self?.id, self?.name]);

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

	return { typers, notifyTyping, notifyAgentThinking };
};
