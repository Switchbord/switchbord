"use client";

// BORD-512/BORD-513 + P0 thread-history hardening: when the operator
// changes the selected conversation, keep the envelope refresh path alive,
// optionally seed/persist through Dexie, and always preserve a direct
// selected-thread network history path. Cache flags may disable IndexedDB
// persistence/metrics; they must not disable `/messages` loading for the
// selected thread.

import type { Message } from "@repo/domain";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { markInboxSelectionOncePerId } from "@/lib/inbox-boot-marks";
import {
	hashMessagesForDivergence,
	syncConversationMessages,
} from "@/lib/inbox-cache/conversation-sync";
import {
	getInboxCacheStore,
	isIndexedDBAvailable,
} from "@/lib/inbox-cache/create-store";
import { getInboxCacheFlags } from "@/lib/inbox-cache/flags";
import { getConversationMessagesFromCache } from "@/lib/inbox-cache/messages";
import { captureCacheEvent } from "@/lib/inbox-cache/posthog";
import type { InboxCacheStore } from "@/lib/inbox-cache/types";
import { _internals as cachedConversationInternals } from "@/lib/inbox-cache/use-cached-conversation";
import {
	bucketInboxPerformanceCount,
	captureInboxPerformance,
	getInboxPerformanceNow,
} from "@/lib/inbox-performance";

const DIVERGENCE_THROTTLE_MS = 60_000;
// BORD-512/BORD-513 P1: selection-effect freshness gate. If we last
// synced this conversation within this window, skip the delta +
// status-reconcile network passes and treat the cached set as
// authoritative. Tab focus / online events always force a reconcile,
// regardless of freshness.
const SELECTION_FRESHNESS_MS = 5_000;
// A selection sync that fails (5xx, offline, cache write error) is retried
// after these delays while the conversation stays selected. Until one lands,
// the pane shows cached history plus what realtime added, and nothing between.
const SYNC_RETRY_DELAYS_MS: readonly number[] = [2_000, 8_000];
const DEFAULT_THREAD_HISTORY_LIMIT = 200;

type MessageHistoryPayload = {
	readonly messages?: readonly Message[];
	readonly pageInfo?: {
		readonly hasMoreBefore?: boolean;
		readonly latestWatermark?: {
			readonly createdAt: string;
			readonly id: string;
		} | null;
		readonly latestUpdatedWatermark?: {
			readonly updatedAt: string;
			readonly id: string;
		} | null;
	};
};

export interface UseConversationCacheEffectInput {
	readonly workspaceId: string | null | undefined;
	readonly cacheOwnerId: string | null | undefined;
	readonly conversationId: string | null | undefined;
	readonly selectedLastMessageAt?: string | null;
	readonly refreshConversations: (
		ids: readonly string[],
	) => Promise<unknown> | unknown;
	// `dropBefore`: drop thread rows created before this time first (the
	// cache replaced its history with the latest window; see
	// SyncConversationMessagesResult.droppedBefore).
	readonly applyOptimisticMessages: (
		conversationId: string,
		messages: readonly Message[],
		options?: { readonly dropBefore?: string },
	) => void;
	readonly store?: InboxCacheStore;
	readonly fetchImpl?: typeof fetch;
	// BORD-512 P2-B (review fix HIGH): optional lifecycle generation
	// snapshot. Async work captures the value at start and bails before
	// applying results if it has advanced — meaning the lifecycle hook
	// fired a clear in the meantime and any post-await write would
	// leak old-scope data into the just-cleared cache. Production
	// passes `useInboxCacheLifecycle().getLifecycleGeneration` (the
	// stable function reference); tests pass () => 0 or a controlled
	// counter.
	readonly getLifecycleGeneration?: () => number;
	// Test seam: delays before retrying a failed selection sync.
	readonly syncRetryDelaysMs?: readonly number[];
}

const messagesPropertyBucket = (count: number): string => {
	if (count === 0) return "0";
	if (count <= 10) return "1-10";
	if (count <= 50) return "11-50";
	if (count <= 200) return "51-200";
	return "201+";
};

const nowMs = getInboxPerformanceNow;

type FetchSelectedThreadMessagesResult = {
	readonly messages: readonly Message[];
	readonly fetchMs: number;
	readonly jsonMs: number;
	readonly totalMs: number;
};

const fetchSelectedThreadMessages = async ({
	conversationId,
	fetchImpl,
}: {
	readonly conversationId: string;
	readonly fetchImpl?: typeof fetch;
}): Promise<FetchSelectedThreadMessagesResult> => {
	const totalStartedAt = nowMs();
	const url = `/api/inbox/conversations/${encodeURIComponent(
		conversationId,
	)}/messages?limit=${DEFAULT_THREAD_HISTORY_LIMIT}`;
	let response: Response;
	let fetchMs = 0;
	try {
		const fetchStartedAt = nowMs();
		response = await (fetchImpl ?? fetch)(url, { cache: "no-store" });
		fetchMs = nowMs() - fetchStartedAt;
	} catch {
		return {
			messages: [],
			fetchMs,
			jsonMs: 0,
			totalMs: nowMs() - totalStartedAt,
		};
	}
	if (!response.ok) {
		return {
			messages: [],
			fetchMs,
			jsonMs: 0,
			totalMs: nowMs() - totalStartedAt,
		};
	}
	try {
		const jsonStartedAt = nowMs();
		const payload = (await response.json()) as MessageHistoryPayload;
		const jsonMs = nowMs() - jsonStartedAt;
		return {
			messages: payload.messages ?? [],
			fetchMs,
			jsonMs,
			totalMs: nowMs() - totalStartedAt,
		};
	} catch {
		return {
			messages: [],
			fetchMs,
			jsonMs: 0,
			totalMs: nowMs() - totalStartedAt,
		};
	}
};

export const useConversationCacheEffect = (
	input: UseConversationCacheEffectInput,
): void => {
	const {
		workspaceId,
		cacheOwnerId,
		conversationId,
		selectedLastMessageAt,
		refreshConversations,
		applyOptimisticMessages,
		store: storeOverride,
		fetchImpl,
		getLifecycleGeneration,
		syncRetryDelaysMs = SYNC_RETRY_DELAYS_MS,
	} = input;

	// Refs hold the latest callbacks so we don't re-run the effect on
	// every parent render — only on selection / scope changes.
	const refreshRef = useRef(refreshConversations);
	const applyRef = useRef(applyOptimisticMessages);
	const retryDelaysRef = useRef(syncRetryDelaysMs);
	useEffect(() => {
		refreshRef.current = refreshConversations;
		applyRef.current = applyOptimisticMessages;
		retryDelaysRef.current = syncRetryDelaysMs;
	}, [refreshConversations, applyOptimisticMessages, syncRetryDelaysMs]);

	const store = useMemo<InboxCacheStore | null>(() => {
		if (storeOverride) return storeOverride;
		if (typeof window === "undefined") return null;
		return getInboxCacheStore();
	}, [storeOverride]);

	const lastDivergenceAtRef = useRef<Map<string, number>>(new Map());
	// One token per (conversationId) selection so a flag flip mid-flight
	// can't double-write the cache or produce duplicate optimistic merges.
	const requestTokenRef = useRef<{ id: string | null; token: number }>({
		id: null,
		token: 0,
	});
	// BORD-995: once-per-selection RUM marks for warm cache paint + hydration.
	const cachePaintIdRef = useRef<string | null>(null);
	const threadHydratedIdRef = useRef<string | null>(null);

	// BORD-512/BORD-513 P1: refs for the focus / online listeners so the
	// listener identity stays stable for add/removeEventListener while
	// the values they read (current conversation + scope) update on
	// every selection. This avoids re-binding listeners on each render
	// and avoids stale-closure races.
	const currentScopeRef = useRef<{
		workspaceId: string;
		cacheOwnerId: string;
		conversationId: string;
	} | null>(null);
	useEffect(() => {
		if (workspaceId && cacheOwnerId && conversationId) {
			currentScopeRef.current = {
				workspaceId,
				cacheOwnerId,
				conversationId,
			};
		} else {
			currentScopeRef.current = null;
		}
	}, [workspaceId, cacheOwnerId, conversationId]);

	const forceReconcile = useCallback(async () => {
		const activeScope = currentScopeRef.current;
		if (!activeScope || !store) return;
		if (typeof window === "undefined") return;
		// BORD-512/BORD-513 P1: capture the request token at call time
		// and short-circuit BEFORE issuing the network request if the
		// user already navigated to a different conversation between
		// the focus/online event and this microtask. The post-await
		// guard alone is dead code because syncConversationMessages
		// writes directly to the cache — by the time we check the
		// token, the side effects have already landed.
		const expectedConversationId = activeScope.conversationId;
		const tokenAtCall = requestTokenRef.current.token;
		const tokenIdAtCall = requestTokenRef.current.id;
		if (tokenIdAtCall !== null && tokenIdAtCall !== expectedConversationId) {
			return;
		}
		let result: Awaited<ReturnType<typeof syncConversationMessages>>;
		try {
			result = await syncConversationMessages({
				...activeScope,
				store,
				fetchImpl,
				mode: "status-reconcile",
			});
		} catch {
			// Defensive: focus-driven reconcile failures must not
			// surface to the renderer.
			return;
		}
		// Post-await invariant check — cheap and helps catch stale
		// follow-on work that we may add later.
		const tokenNow = requestTokenRef.current;
		if (
			tokenNow.id !== null &&
			(tokenNow.id !== expectedConversationId || tokenNow.token !== tokenAtCall)
		) {
			return;
		}
		if (result.droppedBefore) {
			applyRef.current(expectedConversationId, [], {
				dropBefore: result.droppedBefore,
			});
		}
	}, [store, fetchImpl]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const handler = () => {
			void forceReconcile();
		};
		window.addEventListener("focus", handler);
		window.addEventListener("online", handler);
		return () => {
			window.removeEventListener("focus", handler);
			window.removeEventListener("online", handler);
		};
	}, [forceReconcile]);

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

		const tokenSlot = requestTokenRef.current;
		const nextToken = tokenSlot.token + 1;
		requestTokenRef.current = { id: conversationId, token: nextToken };
		// BORD-512 P2-B (review fix HIGH): capture lifecycle generation at
		// the start of the async chain. If the lifecycle hook fires a
		// clear mid-flight, the generation advances and `isCurrent`
		// returns false — preventing post-await writes from leaking
		// old-scope data into the just-cleared cache. When no lifecycle
		// hook is plumbed in (tests, headless contexts), the generation
		// stays constant at 0 and this check is a no-op.
		const startGeneration = getLifecycleGeneration
			? getLifecycleGeneration()
			: 0;
		const isCurrent = () =>
			requestTokenRef.current.id === conversationId &&
			requestTokenRef.current.token === nextToken &&
			(getLifecycleGeneration
				? getLifecycleGeneration() === startGeneration
				: true);

		const scope = { workspaceId, cacheOwnerId, conversationId };
		let disposed = false;
		const retryTimers: ReturnType<typeof setTimeout>[] = [];

		const runCachePath = async (): Promise<readonly Message[] | null> => {
			if (!flags.enabled && !flags.metrics) return [];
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
					// BORD-780 P2-A: when liveQuery is on, the thread pane
					// reads from `useLiveConversationMessages` directly, so
					// we skip the React-state apply entirely. This keeps
					// `localConversations.messages` empty in the liveQuery
					// world (the whole point of P2-A — drop the duplicate
					// per-conversation message arrays from React state to
					// reclaim heap).
					if (!flags.liveQuery) {
						applyRef.current(scope.conversationId, cachedMessages);
					}
					// BORD-995: warm Dexie/cache path painted thread immediately.
					// Fire when cache applies non-empty messages before/without
					// waiting on network. liveQuery path also "paints" via Dexie
					// occupancy even though applyRef is skipped.
					markInboxSelectionOncePerId(
						cachePaintIdRef,
						scope.conversationId,
						"cache_paint",
						{
							message_count_bucket: bucketInboxPerformanceCount(
								cachedMessages.length,
							),
						},
					);
					markInboxSelectionOncePerId(
						threadHydratedIdRef,
						scope.conversationId,
						"thread_hydrated",
						{
							phase: "cache",
							message_count_bucket: bucketInboxPerformanceCount(
								cachedMessages.length,
							),
						},
						{ hydratePath: "cache" },
					);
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
			if (result.droppedBefore) {
				// The cache swapped history it could not connect for the latest
				// window. Thread state still holds those older rows (it only
				// grows), and they would render above a gap: drop them too.
				applyRef.current(scope.conversationId, [], {
					dropBefore: result.droppedBefore,
				});
			}
			if (
				flags.enabled &&
				result.newMessages.length > 0 &&
				cachedMessages !== null &&
				!flags.liveQuery
			) {
				// Re-read after upsert so the renderer sees the merged set
				// (existing cached + new delta + status mutations) without
				// us having to merge in JS.
				// Fallback: if the IndexedDB re-read returns nothing (quota
				// error, schema mismatch, or private-mode eviction), apply the
				// freshly-fetched messages directly so the thread is never left
				// stuck on the single SSR preview bubble.
				//
				// BORD-780 P2-A: when `flags.liveQuery` is on, the thread
				// pane subscribes to the cache directly via
				// `useLiveConversationMessages`. The Dexie write above
				// (inside syncConversationMessages) automatically fires
				// the liveQuery observable, which triggers a re-read in
				// the consumer. This applyRef-based re-read becomes a
				// no-op — the renderer would see the same merged set
				// either way. Skipping it shaves one IDB read + one
				// React state update per sync.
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
						// BORD-995: cold/miss path — first successful apply after network.
						markInboxSelectionOncePerId(
							threadHydratedIdRef,
							scope.conversationId,
							"thread_hydrated",
							{
								phase: "network_merged",
								message_count_bucket: bucketInboxPerformanceCount(
									merged.length,
								),
							},
							{ hydratePath: "reconcile" },
						);
					}
				} catch {
					// Defensive: fall through to the network-result fallback below.
				}
				if (!appliedFromCache && isCurrent()) {
					captureCacheEvent("inbox_thread_cache_read_empty_after_write", {
						workspace_id: scope.workspaceId,
						message_count_bucket: messagesPropertyBucket(
							result.newMessages.length,
						),
					});
					// IndexedDB re-read returned nothing — apply the network
					// fetch result directly so operators always see history.
					applyRef.current(scope.conversationId, result.newMessages);
					markInboxSelectionOncePerId(
						threadHydratedIdRef,
						scope.conversationId,
						"thread_hydrated",
						{
							phase: "network_direct",
							message_count_bucket: bucketInboxPerformanceCount(
								result.newMessages.length,
							),
						},
						{ hydratePath: "network" },
					);
				}
			}
			return result;
		};

		const runShadowMode = async (cachedMessages: readonly Message[]) => {
			// BORD-780 P2-A note: shadow mode compares cache vs network
			// to detect drift. Once liveQuery is the default and the
			// React-state copy is dropped (Phase 2), the cache becomes
			// the renderer's source of truth and "cache vs network"
			// loses its load-bearing meaning. The current cache-disabled
			// path retains usefulness during the rollout (operators on
			// the broadcast-only mode still get divergence telemetry),
			// so this is kept on as-is in Phase 1. Retirement is in
			// scope for a follow-up ticket once liveQuery is the
			// production default.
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

			if (!flags.enabled && !flags.metrics) {
				const directFetch = await fetchSelectedThreadMessages({
					conversationId: scope.conversationId,
					fetchImpl,
				});
				const messages = directFetch.messages;
				captureInboxPerformance("inbox_thread_direct_fetch", {
					phase: "direct_network",
					fetch_ms: Math.round(directFetch.fetchMs),
					json_ms: Math.round(directFetch.jsonMs),
					total_ms: Math.round(directFetch.totalMs),
					message_count_bucket: bucketInboxPerformanceCount(messages.length),
				});
				if (!isCurrent() || messages.length === 0) return;
				const applyStartedAt = nowMs();
				applyRef.current(scope.conversationId, messages);
				captureInboxPerformance("inbox_thread_state_apply", {
					phase: "direct_network",
					duration_ms: Math.round(nowMs() - applyStartedAt),
					message_count_bucket: bucketInboxPerformanceCount(messages.length),
				});
				// BORD-995: allowlisted alias — thread ready after network apply.
				markInboxSelectionOncePerId(
					threadHydratedIdRef,
					scope.conversationId,
					"thread_hydrated",
					{
						phase: "direct_network",
						message_count_bucket: bucketInboxPerformanceCount(messages.length),
					},
					{ hydratePath: "network" },
				);
				captureCacheEvent("inbox_thread_direct_network_apply", {
					workspace_id: scope.workspaceId,
					reason: "cache_disabled",
					message_count_bucket: messagesPropertyBucket(messages.length),
				});
				return;
			}

			// BORD-512/BORD-513 P1: selection-effect freshness gate.
			// If sync_state has a `latestMessageUpdatedAt` watermark
			// (set only after a successful status-reconcile pass) AND
			// its `lastSyncedAt` is within SELECTION_FRESHNESS_MS, we
			// treat the cached set as authoritative for this selection
			// and skip both /messages network passes.
			//
			// Requiring `latestMessageUpdatedAt` (not just any sync_state
			// row) prevents cache-only seeds — `upsertMessages` writes a
			// `latestMessageCreatedAt` sync_state row as a side effect
			// without ever talking to the network — from tripping the
			// gate. The reconcile cursor is the right signal because it
			// only advances after the server confirms we're up to date.
			//
			// First selection of a conversation has no sync_state row
			// (null) and is therefore treated as stale, so users with
			// a freshly-cleared cache still get data.
			let skipSyncPasses = false;
			try {
				const existingSyncState = await store.getSyncStateByConversation(scope);
				if (
					existingSyncState?.lastSyncedAt &&
					existingSyncState.latestMessageUpdatedAt
				) {
					const lastSyncedMs = Date.parse(existingSyncState.lastSyncedAt);
					if (Number.isFinite(lastSyncedMs)) {
						const ageMs = Date.now() - lastSyncedMs;
						const cachedCreatedAt =
							existingSyncState.latestMessageCreatedAt ?? null;
						const selectedEnvelopeIsNewer = Boolean(
							selectedLastMessageAt &&
								(!cachedCreatedAt || selectedLastMessageAt > cachedCreatedAt),
						);
						if (
							ageMs >= 0 &&
							ageMs < SELECTION_FRESHNESS_MS &&
							!selectedEnvelopeIsNewer
						) {
							skipSyncPasses = true;
							captureCacheEvent("inbox_cache_selection_fresh_skip", {
								workspace_id: scope.workspaceId,
								age_ms: Math.round(ageMs),
							});
						}
					}
				}
			} catch {
				// Defensive: if the freshness probe itself throws,
				// fall through to the normal sync path.
				skipSyncPasses = false;
			}
			if (!isCurrent()) return;

			// BORD-812 Step 2: run the delta pass to load the initial
			// ordered window, then let status-reconcile run as a detached
			// background pass. The delta pass fetches the full ascending
			// `/messages` window on a cold cache (no watermark) and writes it
			// to Dexie via upsertMessages — which fires the liveQuery
			// observable and paints the ordered thread on the first frame
			// WITHOUT waiting for the status-reconcile round-trip. This
			// removes the second sequential /messages fetch from the
			// time-to-first-full-thread critical path.
			let syncResult: Awaited<ReturnType<typeof runSync>> | null = null;
			if (!skipSyncPasses) {
				try {
					syncResult = await runSync(cachedMessages, "delta");
				} catch {
					syncResult = null;
				}
				if (!isCurrent()) return;
				if (!syncResult || syncResult.status === "network-error") {
					const retryFailedSync = (attempt: number) => {
						const delayMs = retryDelaysRef.current[attempt];
						if (delayMs === undefined || disposed) return;
						retryTimers.push(
							setTimeout(() => {
								if (disposed || !isCurrent()) return;
								void (async () => {
									let retry: Awaited<ReturnType<typeof runSync>> | null = null;
									try {
										retry = await runSync(cachedMessages, "delta");
									} catch {
										retry = null;
									}
									if (disposed || !isCurrent()) return;
									if (!retry || retry.status === "network-error") {
										retryFailedSync(attempt + 1);
										return;
									}
									try {
										await runSync(cachedMessages, "status-reconcile");
									} catch {
										// The next selection, message or focus syncs again.
									}
								})();
							}, delayMs),
						);
					};
					retryFailedSync(0);
				}

				// Status-reconcile is a background pass: it only picks up
				// status mutations (sent → delivered → read → failed) on
				// already-loaded rows, so it must NOT block the first paint.
				// Fire-and-forget; its Dexie write will still fan out through
				// the liveQuery observable when it lands.
				void (async () => {
					try {
						const reconcileResult = await runSync(
							cachedMessages,
							"status-reconcile",
						);
						if (!isCurrent()) return;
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
						// the selection effect.
					}
				})();
			}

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
		return () => {
			disposed = true;
			for (const timer of retryTimers) clearTimeout(timer);
		};
	}, [
		conversationId,
		workspaceId,
		cacheOwnerId,
		selectedLastMessageAt,
		store,
		fetchImpl,
	]);
};
