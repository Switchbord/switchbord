// BORD-780 P2-A: React hook that subscribes to per-conversation
// message-set changes via the store's observable contract and
// returns `{ messages, status }` to the renderer.
//
// Design:
//   - The observable (Dexie liveQuery / memory-store notifier) fires on
//     every write touching the queried scope.
//   - Each emit triggers a re-read via the existing indexed
//     getConversationMessagesFromCache helper — same O(log N) compound
//     index used everywhere else, so we don't ship a large array
//     through the observable on every emit.
//   - Emits are coalesced via `requestAnimationFrame`. Multiple writes
//     within a paint frame (e.g. a burst of broadcasts or a batch
//     upsert) collapse into one React re-render. Tests pass a
//     `coalesce: "sync"` option to opt out of rAF.
//   - When the store doesn't implement `subscribeToConversationMessages`
//     (legacy stores, partial mocks), the hook degrades to a one-shot
//     read so consumers never get stuck on `status: "loading"`.
//
// Returns an empty-array `messages` (never null) so consumers can
// always pass it down without null checks. `status` distinguishes
// the initial loading frame from a confirmed empty thread.

"use client";

import type { Message } from "@repo/domain";
import { useEffect, useMemo, useState } from "react";
import { getInboxCacheStore } from "./create-store";
import { getConversationMessagesFromCache } from "./messages";
import type { InboxCacheMessageSubscription, InboxCacheStore } from "./types";
import { _internals as cachedConversationInternals } from "./use-cached-conversation";

export type LiveConversationStatus = "loading" | "hit" | "miss";

export interface UseLiveConversationMessagesOptions {
	readonly workspaceId: string | null | undefined;
	readonly cacheOwnerId: string | null | undefined;
	readonly conversationId: string | null | undefined;
	readonly enabled?: boolean;
	readonly store?: InboxCacheStore;
	/**
	 * BORD-780 P2-A: how to coalesce burst emits. Default `"raf"`
	 * (requestAnimationFrame). Tests use `"sync"` to assert against
	 * post-write state without waiting for a paint.
	 */
	readonly coalesce?: "raf" | "sync";
}

export interface UseLiveConversationMessagesResult {
	readonly conversationId: string | null;
	readonly messages: readonly Message[];
	readonly status: LiveConversationStatus;
}

interface UseLiveConversationMessagesState
	extends UseLiveConversationMessagesResult {
	readonly scopeKey: string | null;
}

const buildScopeKey = ({
	workspaceId,
	cacheOwnerId,
	conversationId,
}: {
	readonly workspaceId: string | null | undefined;
	readonly cacheOwnerId: string | null | undefined;
	readonly conversationId: string | null | undefined;
}) =>
	workspaceId && cacheOwnerId && conversationId
		? [workspaceId, cacheOwnerId, conversationId].join("\u001f")
		: null;

const recordsToMessages = (
	records: Awaited<ReturnType<typeof getConversationMessagesFromCache>>,
): readonly Message[] =>
	records.map((r) => cachedConversationInternals.recordToMessage(r));

export const useLiveConversationMessages = (
	options: UseLiveConversationMessagesOptions,
): UseLiveConversationMessagesResult => {
	const {
		workspaceId,
		cacheOwnerId,
		conversationId,
		enabled = true,
		coalesce = "raf",
	} = options;

	const store = useMemo<InboxCacheStore | null>(() => {
		if (options.store) return options.store;
		// Avoid touching IndexedDB during SSR — the hook is "use client"
		// but React 19 still pre-renders client components on the server.
		if (typeof window === "undefined") return null;
		return getInboxCacheStore();
	}, [options.store]);

	const activeScopeKey = buildScopeKey({
		workspaceId,
		cacheOwnerId,
		conversationId,
	});
	const [state, setState] = useState<UseLiveConversationMessagesState>(() => ({
		conversationId: conversationId ?? null,
		messages: [],
		status: "loading",
		scopeKey: activeScopeKey,
	}));

	useEffect(() => {
		if (
			!enabled ||
			!workspaceId ||
			!cacheOwnerId ||
			!conversationId ||
			!store
		) {
			setState({
				conversationId: conversationId ?? null,
				messages: [],
				status: "miss",
				scopeKey: activeScopeKey,
			});
			return;
		}

		setState({
			conversationId,
			messages: [],
			status: "loading",
			scopeKey: activeScopeKey,
		});

		let cancelled = false;
		let rafHandle: number | null = null;

		const apply = async () => {
			if (cancelled) return;
			try {
				const records = await getConversationMessagesFromCache({
					store,
					workspaceId,
					cacheOwnerId,
					conversationId,
				});
				if (cancelled) return;
				const messages = recordsToMessages(records);
				setState({
					conversationId,
					messages,
					status: messages.length > 0 ? "hit" : "miss",
					scopeKey: activeScopeKey,
				});
			} catch {
				if (cancelled) return;
				// IndexedDB error / store recovery in flight — surface as
				// miss so the consumer falls back to its network fetch.
				setState({
					conversationId,
					messages: [],
					status: "miss",
					scopeKey: activeScopeKey,
				});
			}
		};

		const scheduleApply = () => {
			if (coalesce === "sync") {
				void apply();
				return;
			}
			if (rafHandle !== null) return; // already pending
			const raf =
				typeof requestAnimationFrame === "function"
					? requestAnimationFrame
					: (cb: () => void) => {
							// Fallback for environments without rAF (Node tests
							// not using jsdom): collapse to a microtask. 16ms is
							// the conventional paint budget.
							return setTimeout(cb, 16) as unknown as number;
						};
			rafHandle = raf(() => {
				rafHandle = null;
				void apply();
			});
		};

		// Fallback: legacy / partial stores without the subscribe method
		// degrade to a one-shot read.
		if (typeof store.subscribeToConversationMessages !== "function") {
			void apply();
			return () => {
				cancelled = true;
			};
		}

		let sub: InboxCacheMessageSubscription | null = null;
		try {
			sub = store.subscribeToConversationMessages({
				workspaceId,
				cacheOwnerId,
				conversationId,
				onChange: scheduleApply,
			});
		} catch {
			// Subscribe failure (Dexie not yet open, etc.) — fall back to
			// one-shot read. Subsequent renders won't retry; the auth /
			// workspace transition that next fires `useEffect` will.
			void apply();
		}

		return () => {
			cancelled = true;
			if (rafHandle !== null) {
				if (typeof cancelAnimationFrame === "function") {
					try {
						cancelAnimationFrame(rafHandle);
					} catch {
						/* defensive */
					}
				}
				rafHandle = null;
			}
			if (sub) {
				try {
					sub.unsubscribe();
				} catch {
					/* defensive */
				}
			}
		};
	}, [enabled, workspaceId, cacheOwnerId, conversationId, store, coalesce]);

	if (state.scopeKey !== activeScopeKey) {
		return {
			conversationId: conversationId ?? null,
			messages: [],
			status: activeScopeKey ? "loading" : "miss",
		};
	}
	return {
		conversationId: state.conversationId,
		messages: state.messages,
		status: state.status,
	};
};
