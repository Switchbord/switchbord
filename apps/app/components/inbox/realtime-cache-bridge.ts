// BORD-513 Phase 4: realtime-cache bridge.
//
// Pure module that funnels Supabase Realtime broadcast events into a
// syncConversationMessages call so the local cache picks up both new
// messages (delta pass) and status mutations (status-reconcile pass)
// for the affected conversation.
//
// IMPORTANT: this PR ships the bridge module but does NOT wire it
// into inbox-workspace.tsx. Wiring is a thin follow-up in a separate
// PR so we can review the realtime fan-out in isolation. The module
// is exported from `@/lib/inbox-cache` so that follow-up can consume
// it directly.
//
// Behaviour is fully gated by the host; this module never reads the
// kill-switch flags itself. Two gates are enforced here:
//   - duplicate broadcast events for the same conversationId arriving
//     within 250 ms are coalesced into a single sync call so a fan-out
//     storm (e.g. several messages updated in quick succession) doesn't
//     hammer the API.
//   - BORD-513 P0: a global concurrency cap (default 4) and bounded
//     queue (default 64) cap workspace-wide fan-out. Events beyond the
//     queue cap are dropped silently — the next broadcast will pick up
//     the missed state because syncConversationMessages is watermark-driven.
//
// BORD-512 P2-C-1: bounded LRU on `lastDispatchAt` (cap 512 conversations)
// to keep the debounce map from growing without bound in long-lived tabs.
// Host-supplied `onMetric` callback emits queue-drop and dispatch-latency
// events for PostHog observability without coupling the bridge to PostHog.
//
// BORD-781 P2-C-2 (this revision):
//   - Lifecycle: the bridge now exposes a `dispose()` method that drains
//     pending lambdas (no-ops them), aborts in-flight syncs (via an
//     internal AbortController threaded through `fetchImpl`), and sets
//     an internal `disposed` flag checked at the top of every accepted
//     event. Post-dispose calls are silently dropped.
//   - Dispatch metric split: `queueWaitMs` (enqueue → start) is now
//     captured separately from `syncMs` (start → end). The legacy
//     `latencyMs` is preserved as `queueWaitMs + syncMs` for backwards
//     compatibility with existing PostHog dashboards.
//   - Dispatch metric `outcome`: success vs error syncs are now
//     distinguishable in PostHog (`"ok"` | `"error"`).

import {
	type SyncConversationMessagesResult,
	syncConversationMessages,
} from "../../lib/inbox-cache/conversation-sync";
import { upsertConversations } from "../../lib/inbox-cache/conversations";
import { upsertMessages } from "../../lib/inbox-cache/messages";
import type { InboxCacheStore } from "../../lib/inbox-cache/types";

export interface RealtimeBroadcastEvent {
	readonly conversationId: string;
	readonly messageId?: string;
	// BORD-782 P2-C-3: Stage-2 direct-apply envelope. New producers may
	// include the affected message / conversation rows inline so the bridge
	// can write Dexie immediately instead of issuing the legacy two-pass
	// syncConversationMessages("both") fetch. These are intentionally loose
	// record shapes because the payload crosses the realtime boundary; the
	// cache helpers validate required ids and sanitize persisted fields.
	readonly message?: Record<string, unknown>;
	readonly conversation?: Record<string, unknown>;
}

// BORD-512 P2-C-1: structured metric callback fired by the bridge.
// The host wires this to PostHog (or any sink) in inbox-workspace.tsx.
// Errors thrown from the callback are swallowed defensively.
export type RealtimeCacheBridgeMetric =
	| {
			readonly kind: "queue_drop";
			readonly conversationId: string;
			readonly queueDepth: number;
			readonly inFlight: number;
	  }
	| {
			readonly kind: "dispatch";
			readonly conversationId: string;
			// BORD-781 P2-C-2: split metric.
			//   - queueWaitMs: time from bridge invocation to start of sync
			//     (i.e. how long the lambda sat behind the semaphore).
			//   - syncMs: time from start to end of the syncImpl call.
			//   - latencyMs: queueWaitMs + syncMs. Preserved for downstream
			//     PostHog dashboards that key off `latency_ms`.
			//   - outcome: "ok" if syncImpl/direct apply resolved, "error" if it threw.
			//   - payloadPresent: whether the event carried at least one directly
			//     applicable cache payload (`message` or `conversation`). Ops use
			//     this to measure server-side envelope rollout coverage and
			//     fallback rate.
			//   - payloadApplied: whether direct apply actually wrote payload rows.
			//   - fallbackUsed: whether the bridge used the legacy fetch sync path.
			//   - syncStatus: result.status from the direct/fallback path.
			readonly queueWaitMs: number;
			readonly syncMs: number;
			readonly latencyMs: number;
			readonly outcome: "ok" | "error";
			readonly payloadPresent: boolean;
			readonly payloadApplied: boolean;
			readonly fallbackUsed: boolean;
			readonly syncStatus: SyncConversationMessagesResult["status"];
	  }
	| {
			// BORD-512 P2-C-1: emitted when `lastDispatchAt` overflows the LRU
			// cap and the oldest entry is evicted. Ops use this to size the
			// cap: if the eviction rate is non-trivial against a steady
			// conversation count, the cap is too low and conversations are
			// losing their debounce window.
			readonly kind: "lru_evict";
			readonly conversationId: string;
			readonly mapSize: number;
	  };

export interface BridgeRealtimeBroadcastsToCacheInput {
	readonly workspaceId: string;
	readonly cacheOwnerId: string;
	readonly store: InboxCacheStore;
	readonly fetchImpl?: typeof fetch;
	readonly onCacheChanged?: (
		conversationId: string,
		result: SyncConversationMessagesResult,
	) => void;
	// BORD-512 P2-C-1: observability hook fired on queue-drop and dispatch.
	readonly onMetric?: (metric: RealtimeCacheBridgeMetric) => void;
	// Tunable for tests; defaults to 250 ms.
	readonly debounceMs?: number;
	// Tunable for tests; defaults to Date.now.
	readonly nowMs?: () => number;
	// BORD-513 P0: cap concurrent in-flight syncs across the workspace.
	readonly maxConcurrent?: number;
	// BORD-513 P0: cap queued lambdas. Events beyond this are dropped.
	readonly maxQueue?: number;
	// BORD-782 P2-C-3: feature-gate for direct envelope apply. Defaults
	// OFF at the host level; the bridge accepts the option so tests and
	// callers can pin fallback semantics even when payloads are present.
	readonly payloadDirectEnabled?: boolean;
	// Test seam: inject a fake syncConversationMessages so tests can
	// observe concurrency without going through the real fetch path.
	readonly syncImpl?: typeof syncConversationMessages;
}

// BORD-781 P2-C-2: the bridge is now a callable WITH attached lifecycle
// methods. Existing call sites (`void bridge({...})`) work unchanged
// because `bridge` is still a function — `dispose` is just an extra
// property attached via `Object.assign`.
//
// `disposed` is a synchronous getter (the host should never need to
// poll it, but the test suite uses it to verify the post-dispose state).
export type RealtimeCacheBridge = ((
	event: RealtimeBroadcastEvent,
) => Promise<void>) & {
	readonly dispose: () => void;
	readonly disposed: boolean;
};

const DEFAULT_DEBOUNCE_MS = 250;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MAX_QUEUE = 64;

// BORD-512 P2-C-1: cap the per-conversation debounce map. We use a Map
// which preserves insertion order, so evicting the oldest is a single
// shift on the keys iterator. 512 covers typical operator sessions
// without unbounded growth across a multi-day tab.
export const LAST_DISPATCH_LRU_CAP = 512;

const directMessageMatchesEvent = (
	message: Record<string, unknown>,
	workspaceId: string,
	conversationId: string,
): boolean => {
	const messageConversationId =
		typeof message.conversationId === "string"
			? message.conversationId
			: typeof message.conversation_id === "string"
				? message.conversation_id
				: null;
	const messageWorkspaceId = readWorkspaceId(message);
	return (
		(!messageWorkspaceId || messageWorkspaceId === workspaceId) &&
		(!messageConversationId || messageConversationId === conversationId)
	);
};

const directConversationMatchesEvent = (
	conversation: Record<string, unknown>,
	workspaceId: string,
	conversationId: string,
): boolean => {
	const conversationWorkspaceId = readWorkspaceId(conversation);
	return (
		conversation.id === conversationId &&
		(!conversationWorkspaceId || conversationWorkspaceId === workspaceId)
	);
};

const readWorkspaceId = (record: Record<string, unknown>): string | null => {
	if (typeof record.workspaceId === "string") return record.workspaceId;
	if (typeof record.workspace_id === "string") return record.workspace_id;
	return null;
};

export const bridgeRealtimeBroadcastsToCache = (
	input: BridgeRealtimeBroadcastsToCacheInput,
): RealtimeCacheBridge => {
	const {
		workspaceId,
		cacheOwnerId,
		store,
		fetchImpl,
		onCacheChanged,
		onMetric,
		debounceMs = DEFAULT_DEBOUNCE_MS,
		nowMs = () => Date.now(),
		maxConcurrent = DEFAULT_MAX_CONCURRENT,
		maxQueue = DEFAULT_MAX_QUEUE,
		payloadDirectEnabled = false,
		syncImpl = syncConversationMessages,
	} = input;

	// In-memory dedupe keyed by conversationId. We only track the last
	// dispatch time; a second event within `debounceMs` is dropped
	// because the in-flight sync will pick up its mutation too.
	//
	// BORD-512 P2-C-1: bounded LRU. Map preserves insertion order; when
	// size exceeds LAST_DISPATCH_LRU_CAP we delete the first key (oldest
	// insertion). Hits also touch the entry so recently-active
	// conversations stay warm.
	const lastDispatchAt = new Map<string, number>();

	const touchLastDispatch = (conversationId: string, when: number): void => {
		// Delete + set to move to end (most-recently used). Cheap on Map.
		if (lastDispatchAt.has(conversationId)) {
			lastDispatchAt.delete(conversationId);
		}
		lastDispatchAt.set(conversationId, when);
		while (lastDispatchAt.size > LAST_DISPATCH_LRU_CAP) {
			const oldest = lastDispatchAt.keys().next().value;
			if (oldest === undefined) break;
			lastDispatchAt.delete(oldest);
			// BORD-512 P2-C-1: emit eviction metric so ops can size the cap.
			// `onMetric` failures are swallowed by the caller; we also guard
			// here so a buggy sink can't break the bridge's hot path.
			if (onMetric) {
				try {
					onMetric({
						kind: "lru_evict",
						conversationId: oldest,
						mapSize: lastDispatchAt.size,
					});
				} catch {
					// Defensive: telemetry never disrupts the bridge.
				}
			}
		}
	};

	// BORD-513 P0: semaphore + FIFO queue. `inFlight` tracks active
	// sync invocations; `pending` holds lambdas waiting to run. We do
	// not attach the conversationId — once accepted, every event runs
	// to completion in arrival order subject to the concurrency cap.
	//
	// BORD-781 P2-C-2: each pending entry pairs the `start` closure
	// with its `resolve` handle so dispose() can drop queued work
	// without spinning up runSync invocations.
	type Pending = { readonly start: () => void; readonly resolve: () => void };
	let inFlight = 0;
	const pending: Pending[] = [];
	const pendingFallbackConversationIds = new Set<string>();

	// BORD-781 P2-C-2: lifecycle state. Once `disposed` is true:
	//   - bridge callable rejects new events silently
	//   - runSync's top-of-function guard short-circuits any lambda
	//     that already cleared the semaphore
	//   - the AbortController signals abort on the wrapped fetchImpl,
	//     causing in-flight syncs to reject with AbortError (swallowed
	//     by the existing try/catch in runSync)
	let disposed = false;
	const abortController =
		typeof AbortController !== "undefined" ? new AbortController() : null;

	// Wrap fetchImpl so the AbortSignal threads through every sync call.
	// `syncConversationMessages` doesn't accept `signal` directly, but
	// it routes through `fetchImpl(url, init)` and standard `fetch`
	// honours `init.signal`. We merge the bridge's signal with any
	// caller-supplied signal so test seams keep working.
	const baseFetchImpl: typeof fetch =
		fetchImpl ??
		(typeof fetch !== "undefined"
			? (fetch as typeof fetch)
			: ((async () => {
					throw new Error("fetch is not available in this environment");
				}) as unknown as typeof fetch));
	const wrappedFetchImpl: typeof fetch = ((
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		if (!abortController) return baseFetchImpl(input, init);
		// If caller already passed a signal, AbortSignal.any (when
		// available) gives us a merged signal; otherwise the bridge's
		// signal takes precedence — caller can still observe their own
		// signal via the init they constructed.
		const callerSignal = init?.signal;
		// biome-ignore lint/suspicious/noExplicitAny: AbortSignal.any is a recent runtime addition not always typed
		const anyFn = (AbortSignal as any).any as
			| ((signals: readonly AbortSignal[]) => AbortSignal)
			| undefined;
		const mergedSignal =
			callerSignal && typeof anyFn === "function"
				? anyFn([callerSignal, abortController.signal])
				: abortController.signal;
		return baseFetchImpl(input, { ...init, signal: mergedSignal });
	}) as typeof fetch;

	const emitMetric = (metric: RealtimeCacheBridgeMetric): void => {
		if (!onMetric) return;
		try {
			onMetric(metric);
		} catch {
			// Host callback failures are isolated from the bridge.
		}
	};

	const drain = () => {
		while (inFlight < maxConcurrent && pending.length > 0) {
			const next = pending.shift();
			if (next) next.start();
		}
	};

	const applyDirectPayload = async (
		event: RealtimeBroadcastEvent,
	): Promise<SyncConversationMessagesResult | null> => {
		if (!payloadDirectEnabled) return null;
		const hasMessage = Boolean(event.message);
		const hasConversation = Boolean(event.conversation);
		if (!hasMessage && !hasConversation) return null;
		if (
			event.message &&
			!directMessageMatchesEvent(
				event.message,
				workspaceId,
				event.conversationId,
			)
		) {
			throw new Error("direct message payload does not match event scope");
		}
		if (
			event.conversation &&
			!directConversationMatchesEvent(
				event.conversation,
				workspaceId,
				event.conversationId,
			)
		) {
			throw new Error("direct conversation payload does not match event scope");
		}

		const writeStart = nowMs();
		const messages = event.message ? [event.message] : [];
		if (event.conversation) {
			await upsertConversations({
				store,
				workspaceId,
				cacheOwnerId,
				conversations: [event.conversation],
			});
		}
		if (messages.length > 0) {
			await upsertMessages({
				store,
				workspaceId,
				cacheOwnerId,
				conversationId: event.conversationId,
				messages,
			});
		}

		return {
			newMessages:
				messages as unknown as SyncConversationMessagesResult["newMessages"],
			cacheWriteMs: Math.max(0, nowMs() - writeStart),
			status: "ok",
		};
	};

	const runFallbackSync = (
		conversationId: string,
	): Promise<SyncConversationMessagesResult> =>
		syncImpl({
			workspaceId,
			cacheOwnerId,
			conversationId,
			store,
			fetchImpl: wrappedFetchImpl,
			mode: "both",
		});

	const runSync = async (
		event: RealtimeBroadcastEvent,
		startedAtMs: number,
		enqueuedAtMs: number,
	): Promise<void> => {
		const { conversationId } = event;
		const payloadPresent = Boolean(event.message || event.conversation);
		// BORD-781 P2-C-2: guard against late dispose between schedule
		// admission and runSync invocation. If we're disposed by the
		// time the semaphore admits this lambda, emit a dispatch metric
		// with outcome="error" so the dispose-induced drop is visible
		// in PostHog, then return without touching the store.
		if (disposed) {
			emitMetric({
				kind: "dispatch",
				conversationId,
				queueWaitMs: Math.max(0, startedAtMs - enqueuedAtMs),
				syncMs: 0,
				latencyMs: Math.max(0, startedAtMs - enqueuedAtMs),
				outcome: "error",
				payloadPresent,
				payloadApplied: false,
				fallbackUsed: false,
				syncStatus: "skipped",
			});
			return;
		}

		let result: SyncConversationMessagesResult;
		let payloadApplied = false;
		let fallbackUsed = false;
		try {
			// BORD-782 P2-C-3: if the broadcast envelope already carries
			// cache-safe row payloads, write those directly and skip the
			// legacy network sync. If payload apply throws (malformed row,
			// Dexie failure, quota, etc.) fall back to syncConversationMessages
			// below so legacy correctness is preserved during rollout.
			const directResult = await applyDirectPayload(event);
			if (directResult) {
				result = directResult;
				payloadApplied = true;
			} else {
				// Fallback path: a "both" sync call runs the delta pass (new
				// rows) followed by status-reconcile (mutations on cached rows).
				// The fetched payload is small thanks to watermarks and remains
				// the permanent safety net for legacy producers / schema drift.
				fallbackUsed = true;
				result = await runFallbackSync(conversationId);
			}
		} catch {
			try {
				fallbackUsed = true;
				result = await runFallbackSync(conversationId);
			} catch {
				// Defensive: the bridge MUST NOT propagate errors into the
				// realtime listener — that would tear down the subscription.
				// Still emit a dispatch metric so the latency tail is observable.
				const endedAt = nowMs();
				emitMetric({
					kind: "dispatch",
					conversationId,
					queueWaitMs: Math.max(0, startedAtMs - enqueuedAtMs),
					syncMs: Math.max(0, endedAt - startedAtMs),
					latencyMs: Math.max(0, endedAt - enqueuedAtMs),
					outcome: "error",
					payloadPresent,
					payloadApplied,
					fallbackUsed,
					syncStatus: "network-error",
				});
				return;
			}
		}
		const outcome: "ok" | "error" =
			result.status === "network-error" ? "error" : "ok";

		const endedAt = nowMs();
		emitMetric({
			kind: "dispatch",
			conversationId,
			queueWaitMs: Math.max(0, startedAtMs - enqueuedAtMs),
			syncMs: Math.max(0, endedAt - startedAtMs),
			latencyMs: Math.max(0, endedAt - enqueuedAtMs),
			outcome,
			payloadPresent,
			payloadApplied,
			fallbackUsed,
			syncStatus: result.status,
		});

		// BORD-781 P2-C-2: post-dispose, do not surface a cache-changed
		// notification — the host has already torn down its consumers.
		if (disposed) return;
		try {
			onCacheChanged?.(conversationId, result);
		} catch {
			// Host callback failures are isolated from the bridge.
		}
	};

	const schedule = (
		event: RealtimeBroadcastEvent,
		enqueuedAt: number,
	): Promise<void> =>
		new Promise<void>((resolve) => {
			const start = () => {
				inFlight += 1;
				const startedAt = nowMs();
				runSync(event, startedAt, enqueuedAt).finally(() => {
					inFlight -= 1;
					drain();
					resolve();
				});
			};

			if (inFlight < maxConcurrent) {
				start();
				return;
			}

			if (pending.length >= maxQueue) {
				// Drop: a later broadcast will re-trigger the sync, and the
				// watermark cursor means we won't miss state.
				emitMetric({
					kind: "queue_drop",
					conversationId: event.conversationId,
					queueDepth: pending.length,
					inFlight,
				});
				resolve();
				return;
			}

			pending.push({ start, resolve });
		});

	const dispatch = async (event: RealtimeBroadcastEvent): Promise<void> => {
		if (disposed) return;
		const { conversationId } = event;
		if (!conversationId) return;
		const enqueuedAt = nowMs();
		const previous = lastDispatchAt.get(conversationId) ?? 0;
		const payloadPresent = Boolean(event.message || event.conversation);
		if (enqueuedAt - previous < debounceMs) {
			if (payloadPresent) {
				if (pendingFallbackConversationIds.has(conversationId)) {
					touchLastDispatch(conversationId, enqueuedAt);
					return;
				}
				// BORD-782: direct-payload events are row-specific. Dropping a
				// second payload inside the debounce window is unsafe because
				// the first direct write does NOT fetch a watermark delta that
				// would pick up sibling rows. Convert coalesced payload bursts
				// into a trailing no-payload fallback sync instead: it preserves
				// the historical "one fetch catches all" safety property while
				// still preventing N fetches in a burst. We keep at most one
				// trailing fallback per conversation at a time.
				touchLastDispatch(conversationId, enqueuedAt);
				pendingFallbackConversationIds.add(conversationId);
				try {
					await schedule({ conversationId }, enqueuedAt);
				} finally {
					pendingFallbackConversationIds.delete(conversationId);
				}
				return;
			}
			// Still refresh recency so the LRU keeps active conversations.
			touchLastDispatch(conversationId, previous);
			return;
		}
		touchLastDispatch(conversationId, enqueuedAt);
		await schedule(event, enqueuedAt);
	};

	// BORD-781 P2-C-2: tear-down primitive. After dispose():
	//   - new events are dropped at the top of the callable
	//   - any pending lambdas in the FIFO queue are drained as no-ops
	//     (their schedule() promises resolve so callers awaiting them
	//     don't hang)
	//   - the AbortController signals all wrapped fetches; in-flight
	//     syncs reject with AbortError and are caught by runSync's
	//     try/catch
	//   - the `disposed` short-circuit at the top of runSync covers
	//     the race window between schedule() admission and runSync
	//     entry (where the lambda already grabbed an inFlight slot)
	const dispose = (): void => {
		if (disposed) return;
		disposed = true;
		// Drain pending without spinning up runSync invocations: just
		// resolve each waiter so callers awaiting `await bridge(...)`
		// don't hang. inFlight does not change (these lambdas never
		// ran).
		const queued = pending.splice(0, pending.length);
		for (const entry of queued) {
			entry.resolve();
		}
		// BORD-781 P2-C-2 (review LOW-3): clear the per-conversation
		// debounce map so the bridge releases its references promptly
		// even if the host accidentally holds a stale pointer past
		// dispose.
		lastDispatchAt.clear();
		// Abort any in-flight fetches. The wrapped fetchImpl will
		// surface AbortError into syncImpl, which the existing
		// try/catch in runSync swallows. runSync's post-await
		// `disposed` check then suppresses the onCacheChanged
		// notification, and a final "error" dispatch metric is
		// emitted for observability.
		abortController?.abort();
	};

	// Attach lifecycle properties to the dispatch callable.
	const bridge = dispatch as RealtimeCacheBridge;
	Object.defineProperty(bridge, "dispose", {
		value: dispose,
		writable: false,
		configurable: false,
		enumerable: false,
	});
	Object.defineProperty(bridge, "disposed", {
		get: () => disposed,
		configurable: false,
		enumerable: false,
	});
	return bridge;
};
