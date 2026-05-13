"use client";

// BORD-512 Phase 3: when the operator changes the selected
// conversation, prime the message thread from the local cache (if the
// flag is on) and reconcile against the network in the background.
//
// Both behaviours are gated:
//   - inboxLocalCacheEnabled         → serve from cache
//   - inboxLocalCacheMetricsEnabled  → shadow-mode harness + PostHog events
//
// Production reads default both to OFF, so this hook is a strict
// no-op-with-pass-through to refreshConversations until enabled.

import type { Message } from "@repo/domain";
import { useEffect, useMemo, useRef } from "react";
import {
	hashMessagesForDivergence,
	syncConversationMessages,
} from "@/lib/inbox-cache/conversation-sync";
import {
	createDefaultInboxCacheStore,
	isIndexedDBAvailable,
} from "@/lib/inbox-cache/create-store";
import { getInboxCacheFlags } from "@/lib/inbox-cache/flags";
import { getConversationMessagesFromCache } from "@/lib/inbox-cache/messages";
import { captureCacheEvent } from "@/lib/inbox-cache/posthog";
import type { InboxCacheStore } from "@/lib/inbox-cache/types";
import { _internals as cachedConversationInternals } from "@/lib/inbox-cache/use-cached-conversation";

const DIVERGENCE_THROTTLE_MS = 60_000;

export interface UseConversationCacheEffectInput {
	readonly workspaceId: string | null | undefined;
	readonly cacheOwnerId: string | null | undefined;
	readonly conversationId: string | null | undefined;
	readonly refreshConversations: (
		ids: readonly string[],
	) => Promise<unknown> | unknown;
	readonly applyOptimisticMessages: (
		conversationId: string,
		messages: readonly Message[],
	) => void;
	readonly store?: InboxCacheStore;
	readonly fetchImpl?: typeof fetch;
}

const messagesPropertyBucket = (count: number): string => {
	if (count === 0) return "0";
	if (count <= 10) return "1-10";
	if (count <= 50) return "11-50";
	if (count <= 200) return "51-200";
	return "201+";
};

const nowMs = () =>
	typeof performance !== "undefined" && typeof performance.now === "function"
		? performance.now()
		: Date.now();

export const useConversationCacheEffect = (
	input: UseConversationCacheEffectInput,
): void => {
	const {
		workspaceId,
		cacheOwnerId,
		conversationId,
		refreshConversations,
		applyOptimisticMessages,
		store: storeOverride,
		fetchImpl,
	} = input;

	// Refs hold the latest callbacks so we don't re-run the effect on
	// every parent render — only on selection / scope changes.
	const refreshRef = useRef(refreshConversations);
	const applyRef = useRef(applyOptimisticMessages);
	useEffect(() => {
		refreshRef.current = refreshConversations;
		applyRef.current = applyOptimisticMessages;
	}, [refreshConversations, applyOptimisticMessages]);

	const store = useMemo<InboxCacheStore | null>(() => {
		if (storeOverride) return storeOverride;
		if (typeof window === "undefined") return null;
		return createDefaultInboxCacheStore();
	}, [storeOverride]);

	const lastDivergenceAtRef = useRef<Map<string, number>>(new Map());
	// One token per (conversationId) selection so a flag flip mid-flight
	// can't double-write the cache or produce duplicate optimistic merges.
	const requestTokenRef = useRef<{ id: string | null; token: number }>({
		id: null,
		token: 0,
	});

	useEffect(() => {
		if (!conversationId) {
			return;
		}
		// Always preserve the existing aggregate refresh path. Even if the
		// cache is enabled, refreshConversations brings the conversation
		// envelope (assignees, tags, subject, slaDeadline, ...) up to
		// date — Phase 3 only addresses the message thread.
		void refreshRef.current([conversationId]);

		if (!workspaceId || !cacheOwnerId || !store) {
			return;
		}
		if (typeof window === "undefined") {
			return;
		}
		// In SSR/test environments without indexedDB the memory store is
		// always empty on first selection, so the cache path is a no-op
		// other than emitting a single miss event. We still let the
		// shadow-mode harness run because tests stub fetch.
		void isIndexedDBAvailable;

		const flags = getInboxCacheFlags();
		if (!flags.enabled && !flags.metrics) {
			// Production default: nothing to do.
			return;
		}

		const tokenSlot = requestTokenRef.current;
		const nextToken = tokenSlot.token + 1;
		requestTokenRef.current = { id: conversationId, token: nextToken };
		const isCurrent = () =>
			requestTokenRef.current.id === conversationId &&
			requestTokenRef.current.token === nextToken;

		const scope = { workspaceId, cacheOwnerId, conversationId };

		const runCachePath = async (): Promise<readonly Message[] | null> => {
			const startedAt = nowMs();
			let cachedRecords: Awaited<
				ReturnType<typeof getConversationMessagesFromCache>
			> = [];
			try {
				cachedRecords = await getConversationMessagesFromCache({
					store,
					...scope,
				});
			} catch {
				cachedRecords = [];
			}
			if (!isCurrent()) return null;

			const cachedMessages = cachedRecords.map((record) =>
				cachedConversationInternals.recordToMessage(record),
			);

			if (flags.enabled) {
				if (cachedMessages.length > 0) {
					applyRef.current(scope.conversationId, cachedMessages);
					captureCacheEvent("inbox_cache_hit", {
						workspace_id: scope.workspaceId,
						message_count_bucket: messagesPropertyBucket(cachedMessages.length),
						cache_lookup_ms: Math.round(nowMs() - startedAt),
					});
				} else {
					captureCacheEvent("inbox_cache_miss", {
						workspace_id: scope.workspaceId,
					});
				}
			}
			return cachedMessages;
		};

		const runSync = async (
			cachedMessages: readonly Message[] | null,
			mode: "delta" | "status-reconcile",
		) => {
			const result = await syncConversationMessages({
				...scope,
				store,
				fetchImpl,
				mode,
			});
			if (!isCurrent()) return result;
			if (result.cacheWriteMs > 0) {
				captureCacheEvent("inbox_cache_write_ms", {
					workspace_id: scope.workspaceId,
					duration_ms: Math.round(result.cacheWriteMs),
					message_count_bucket: messagesPropertyBucket(
						result.newMessages.length,
					),
				});
			}
			if (
				flags.enabled &&
				result.newMessages.length > 0 &&
				cachedMessages !== null
			) {
				// Re-read after upsert so the renderer sees the merged set
				// (existing cached + new delta + status mutations) without
				// us having to merge in JS.
				// Fallback: if the IndexedDB re-read returns nothing (quota
				// error, schema mismatch, or private-mode eviction), apply the
				// freshly-fetched messages directly so the thread is never left
				// stuck on the single SSR preview bubble.
				let appliedFromCache = false;
				try {
					const merged = (
						await getConversationMessagesFromCache({ store, ...scope })
					).map((record) =>
						cachedConversationInternals.recordToMessage(record),
					);
					if (isCurrent() && merged.length > 0) {
						applyRef.current(scope.conversationId, merged);
						appliedFromCache = true;
					}
				} catch {
					// Defensive: fall through to the network-result fallback below.
				}
				if (!appliedFromCache && isCurrent()) {
					// IndexedDB re-read returned nothing — apply the network
					// fetch result directly so operators always see history.
					applyRef.current(scope.conversationId, result.newMessages);
				}
			}
			return result;
		};

		const runShadowMode = async (cachedMessages: readonly Message[]) => {
			const lastFiredAt =
				lastDivergenceAtRef.current.get(scope.conversationId) ?? 0;
			if (Date.now() - lastFiredAt < DIVERGENCE_THROTTLE_MS) {
				return;
			}
			let networkMessages: readonly Message[] = [];
			try {
				const url = `/api/inbox/conversations/${encodeURIComponent(
					scope.conversationId,
				)}/messages?limit=200`;
				const response = await (fetchImpl ?? fetch)(url, {
					cache: "no-store",
				});
				if (!response.ok) return;
				const payload = (await response.json()) as {
					messages?: readonly Message[];
				};
				networkMessages = payload.messages ?? [];
			} catch {
				return;
			}
			if (!isCurrent()) return;
			const [cachedHash, networkHash] = await Promise.all([
				hashMessagesForDivergence(cachedMessages),
				hashMessagesForDivergence(networkMessages),
			]);
			if (cachedHash === networkHash) return;
			lastDivergenceAtRef.current.set(scope.conversationId, Date.now());
			captureCacheEvent("inbox_cache_divergence", {
				workspace_id: scope.workspaceId,
				cached_hash: cachedHash,
				network_hash: networkHash,
				cached_count: cachedMessages.length,
				network_count: networkMessages.length,
			});
		};

		void (async () => {
			const cachedMessages = await runCachePath();
			if (!isCurrent()) return;

			// BORD-513: run delta first so newly-arrived messages land in
			// the cache, then run status-reconcile so already-cached rows
			// pick up status mutations (sent → delivered → read → failed).
			let syncResult: Awaited<ReturnType<typeof runSync>> | null = null;
			try {
				syncResult = await runSync(cachedMessages, "delta");
			} catch {
				syncResult = null;
			}
			if (!isCurrent()) return;

			try {
				const reconcileResult = await runSync(
					cachedMessages,
					"status-reconcile",
				);
				// The reconcile pass's newMessages are mutation rows the
				// renderer should also see; runSync already re-read the
				// cache and applied above, so this is for write metrics.
				if (syncResult && reconcileResult.cacheWriteMs > 0) {
					syncResult = {
						...syncResult,
						cacheWriteMs:
							syncResult.cacheWriteMs + reconcileResult.cacheWriteMs,
						newMessages: [
							...syncResult.newMessages,
							...reconcileResult.newMessages,
						],
					};
				}
			} catch {
				// Defensive: status-reconcile failures must not break
				// the selection effect or block shadow-mode below.
			}
			if (!isCurrent()) return;

			// Shadow mode: metrics on, cache off — emit divergence on hash mismatch.
			if (flags.metrics && !flags.enabled) {
				let cachedSnapshot = cachedMessages ?? [];
				if (syncResult && syncResult.newMessages.length > 0) {
					try {
						cachedSnapshot = (
							await getConversationMessagesFromCache({ store, ...scope })
						).map((record) =>
							cachedConversationInternals.recordToMessage(record),
						);
					} catch {
						// Use the pre-sync snapshot.
					}
				}
				if (!isCurrent()) return;
				await runShadowMode(cachedSnapshot);
			}
		})();
	}, [conversationId, workspaceId, cacheOwnerId, store, fetchImpl]);
};
