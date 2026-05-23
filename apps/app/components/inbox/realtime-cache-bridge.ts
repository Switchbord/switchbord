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

import {
	type SyncConversationMessagesResult,
	syncConversationMessages,
} from "../../lib/inbox-cache/conversation-sync";
import type { InboxCacheStore } from "../../lib/inbox-cache/types";

export interface RealtimeBroadcastEvent {
	readonly conversationId: string;
	readonly messageId?: string;
}

export interface BridgeRealtimeBroadcastsToCacheInput {
	readonly workspaceId: string;
	readonly cacheOwnerId: string;
	readonly store: InboxCacheStore;
	readonly fetchImpl?: typeof fetch;
	readonly onCacheChanged?: (
		conversationId: string,
		result: SyncConversationMessagesResult,
	) => void;
	// Tunable for tests; defaults to 250 ms.
	readonly debounceMs?: number;
	// Tunable for tests; defaults to Date.now.
	readonly nowMs?: () => number;
	// BORD-513 P0: cap concurrent in-flight syncs across the workspace.
	readonly maxConcurrent?: number;
	// BORD-513 P0: cap queued lambdas. Events beyond this are dropped.
	readonly maxQueue?: number;
	// Test seam: inject a fake syncConversationMessages so tests can
	// observe concurrency without going through the real fetch path.
	readonly syncImpl?: typeof syncConversationMessages;
}

export type RealtimeCacheBridge = (
	event: RealtimeBroadcastEvent,
) => Promise<void>;

const DEFAULT_DEBOUNCE_MS = 250;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MAX_QUEUE = 64;

export const bridgeRealtimeBroadcastsToCache = (
	input: BridgeRealtimeBroadcastsToCacheInput,
): RealtimeCacheBridge => {
	const {
		workspaceId,
		cacheOwnerId,
		store,
		fetchImpl,
		onCacheChanged,
		debounceMs = DEFAULT_DEBOUNCE_MS,
		nowMs = () => Date.now(),
		maxConcurrent = DEFAULT_MAX_CONCURRENT,
		maxQueue = DEFAULT_MAX_QUEUE,
		syncImpl = syncConversationMessages,
	} = input;

	// In-memory dedupe keyed by conversationId. We only track the last
	// dispatch time; a second event within `debounceMs` is dropped
	// because the in-flight sync will pick up its mutation too.
	const lastDispatchAt = new Map<string, number>();

	// BORD-513 P0: semaphore + FIFO queue. `inFlight` tracks active
	// sync invocations; `pending` holds lambdas waiting to run. We do
	// not attach the conversationId — once accepted, every event runs
	// to completion in arrival order subject to the concurrency cap.
	let inFlight = 0;
	const pending: Array<() => void> = [];

	const drain = () => {
		while (inFlight < maxConcurrent && pending.length > 0) {
			const next = pending.shift();
			if (next) next();
		}
	};

	const runSync = async (conversationId: string): Promise<void> => {
		// We don't currently have a /messages?ids= endpoint — the
		// cheapest correct option is a "both" sync call, which runs
		// the delta pass (picks up new rows) followed by the
		// status-reconcile pass (picks up mutations on already-cached
		// rows). The fetched payload is small thanks to the watermarks.
		let result: SyncConversationMessagesResult;
		try {
			result = await syncImpl({
				workspaceId,
				cacheOwnerId,
				conversationId,
				store,
				fetchImpl,
				mode: "both",
			});
		} catch {
			// Defensive: the bridge MUST NOT propagate errors into the
			// realtime listener — that would tear down the subscription.
			return;
		}

		try {
			onCacheChanged?.(conversationId, result);
		} catch {
			// Host callback failures are isolated from the bridge.
		}
	};

	const schedule = (conversationId: string): Promise<void> =>
		new Promise<void>((resolve) => {
			const start = () => {
				inFlight += 1;
				runSync(conversationId).finally(() => {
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
				resolve();
				return;
			}

			pending.push(start);
		});

	return async (event: RealtimeBroadcastEvent) => {
		const { conversationId } = event;
		if (!conversationId) return;
		const now = nowMs();
		const previous = lastDispatchAt.get(conversationId) ?? 0;
		if (now - previous < debounceMs) {
			return;
		}
		lastDispatchAt.set(conversationId, now);
		await schedule(conversationId);
	};
};
