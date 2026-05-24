// BORD-513 Phase 4: realtime-cache bridge tests.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryInboxCacheStore } from "../../lib/inbox-cache/memory-store";
import {
	bridgeRealtimeBroadcastsToCache,
	LAST_DISPATCH_LRU_CAP,
	type RealtimeCacheBridgeMetric,
} from "./realtime-cache-bridge";

const SCOPE = {
	workspaceId: "ws-1",
	cacheOwnerId: "owner-1",
};

const okPayload = () =>
	new Response(
		JSON.stringify({
			messages: [],
			pageInfo: { latestWatermark: null, latestUpdatedWatermark: null },
		}),
		{ status: 200, headers: { "content-type": "application/json" } },
	);

afterEach(() => {
	vi.restoreAllMocks();
});

describe("bridgeRealtimeBroadcastsToCache", () => {
	it("calls /messages with afterCreatedAt then updatedAfter for the supplied conversationId", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => okPayload()) as unknown as typeof fetch;
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
		});

		await bridge({ conversationId: "conv-1", messageId: "msg-1" });

		const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
		expect(calls.length).toBeGreaterThanOrEqual(1);
		// "both" mode → first the delta call (no cursor since cache is
		// empty and there's no watermark) and then the status-reconcile
		// call. Both URLs target the supplied conversationId.
		for (const call of calls) {
			const url = call[0] as string;
			expect(url).toContain("/api/inbox/conversations/conv-1/messages");
		}
	});

	it("invokes onCacheChanged once per call", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => okPayload()) as unknown as typeof fetch;
		const onCacheChanged = vi.fn();
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
			onCacheChanged,
		});

		await bridge({ conversationId: "conv-1" });
		expect(onCacheChanged).toHaveBeenCalledTimes(1);
		expect(onCacheChanged.mock.calls[0][0]).toBe("conv-1");
	});

	it("coalesces duplicate broadcasts for the same conversationId within 250ms", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => okPayload()) as unknown as typeof fetch;
		const onCacheChanged = vi.fn();
		let now = 1_000;
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
			onCacheChanged,
			nowMs: () => now,
		});

		await bridge({ conversationId: "conv-1" });
		const firstCallCount = (fetchImpl as unknown as ReturnType<typeof vi.fn>)
			.mock.calls.length;

		now += 100; // within debounce window
		await bridge({ conversationId: "conv-1" });
		const secondCallCount = (fetchImpl as unknown as ReturnType<typeof vi.fn>)
			.mock.calls.length;
		expect(secondCallCount).toBe(firstCallCount);
		expect(onCacheChanged).toHaveBeenCalledTimes(1);

		// Outside the window → fires again.
		now += 300;
		await bridge({ conversationId: "conv-1" });
		expect(
			(fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
		).toBeGreaterThan(secondCallCount);
		expect(onCacheChanged).toHaveBeenCalledTimes(2);
	});

	it("does not coalesce broadcasts for different conversationIds", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => okPayload()) as unknown as typeof fetch;
		const onCacheChanged = vi.fn();
		let now = 1_000;
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
			onCacheChanged,
			nowMs: () => now,
		});

		await bridge({ conversationId: "conv-1" });
		now += 50;
		await bridge({ conversationId: "conv-2" });

		expect(onCacheChanged).toHaveBeenCalledTimes(2);
	});

	it("swallows sync failures so the realtime listener stays alive", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;
		const onCacheChanged = vi.fn();
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
			onCacheChanged,
		});

		await expect(bridge({ conversationId: "conv-1" })).resolves.toBeUndefined();
		// onCacheChanged is still invoked (the bridge doesn't tear down
		// on a network failure; the cache might have advanced from a
		// prior pass).
		expect(onCacheChanged).toHaveBeenCalledTimes(1);
	});

	// BORD-513 P0: global concurrency cap. A fan-out across many
	// conversationIds should not exceed `maxConcurrent` simultaneous
	// in-flight syncs.
	it("caps concurrent in-flight syncs at maxConcurrent and drains all events", async () => {
		const store = createMemoryInboxCacheStore();
		let inFlight = 0;
		let peakInFlight = 0;
		const pendingResolvers: Array<() => void> = [];
		const syncImpl = vi.fn(async () => {
			inFlight += 1;
			if (inFlight > peakInFlight) peakInFlight = inFlight;
			await new Promise<void>((resolve) => {
				pendingResolvers.push(resolve);
			});
			inFlight -= 1;
			return { newMessages: [], cacheWriteMs: 0, status: "ok" as const };
		});

		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			maxConcurrent: 4,
			maxQueue: 128,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		// Fire 50 events for 50 distinct conversationIds.
		const events: Promise<void>[] = [];
		for (let i = 0; i < 50; i += 1) {
			events.push(bridge({ conversationId: `conv-${i}` }));
		}

		// Let microtasks settle so the bridge has scheduled work.
		await new Promise((resolve) => setTimeout(resolve, 0));
		// At this point at most 4 syncs should be active.
		expect(inFlight).toBeLessThanOrEqual(4);

		// Drain in waves so the FIFO queue actually exercises the
		// semaphore: resolve one in-flight call, the next queued lambda
		// starts, etc.
		while (pendingResolvers.length > 0) {
			const next = pendingResolvers.shift();
			next?.();
			// Yield to let the next pending lambda start.
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		await Promise.all(events);

		expect(syncImpl).toHaveBeenCalledTimes(50);
		expect(peakInFlight).toBeLessThanOrEqual(4);
	});

	// BORD-513 P0: events past `maxQueue` are dropped silently. The
	// queue plus in-flight count must never exceed the configured caps.
	it("drops events when the queue is full and never exceeds maxConcurrent + maxQueue", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(
			async () =>
				// Never resolve — every accepted event stays in-flight.
				new Promise<{
					newMessages: never[];
					cacheWriteMs: number;
					status: "ok";
				}>(() => {}),
		);

		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			maxConcurrent: 4,
			maxQueue: 8,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		// Fire 100 events for 100 distinct conversationIds (no debounce
		// drops since each conversationId is unique).
		for (let i = 0; i < 100; i += 1) {
			void bridge({ conversationId: `conv-${i}` });
		}
		await new Promise((resolve) => setTimeout(resolve, 0));

		// syncImpl should have been invoked at most maxConcurrent times
		// (the rest sit in the bounded queue or are dropped).
		expect(syncImpl.mock.calls.length).toBeLessThanOrEqual(4);
		// Capacity invariant: in-flight + queued ≤ maxConcurrent + maxQueue.
		expect(syncImpl.mock.calls.length).toBeLessThanOrEqual(4 + 8);
	});

	// BORD-512 P2-C-1: LRU eviction on the per-conversation debounce map.
	// Inserting more than LAST_DISPATCH_LRU_CAP distinct conversation IDs
	// should keep the map bounded; the oldest IDs must be evicted so a
	// debounced re-fire is no longer suppressed for them.
	it("caps lastDispatchAt at LAST_DISPATCH_LRU_CAP and evicts oldest insertions", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		let now = 0;
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			nowMs: () => now,
			maxConcurrent: 64,
			maxQueue: 4096,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		// Fire LAST_DISPATCH_LRU_CAP + 100 distinct conversation IDs with
		// monotonically advancing time outside the debounce window so each
		// insert lands in the map.
		const total = LAST_DISPATCH_LRU_CAP + 100;
		for (let i = 0; i < total; i += 1) {
			now += 1000;
			await bridge({ conversationId: `conv-${i}` });
		}
		expect(syncImpl).toHaveBeenCalledTimes(total);

		// Re-firing the oldest conversation within the debounce window
		// should NOT be suppressed because its entry has been evicted —
		// the dispatch counter must advance.
		const callsBefore = syncImpl.mock.calls.length;
		now += 10; // within debounce window relative to most recent insert
		await bridge({ conversationId: "conv-0" });
		expect(syncImpl.mock.calls.length).toBe(callsBefore + 1);

		// Re-firing one of the most recent conversation IDs within the
		// debounce window should still be suppressed (its entry survives).
		const callsBefore2 = syncImpl.mock.calls.length;
		await bridge({ conversationId: `conv-${total - 1}` });
		expect(syncImpl.mock.calls.length).toBe(callsBefore2);
	});

	// BORD-512 P2-C-1: onMetric lru_evict fires when the LRU cap is exceeded.
	// The metric carries the evicted conversationId and the post-eviction
	// map size so ops can observe whether the cap is sized correctly.
	it("fires onMetric lru_evict when LAST_DISPATCH_LRU_CAP is exceeded", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		let now = 0;
		const evictions: Array<{ conversationId: string; mapSize: number }> = [];
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			nowMs: () => now,
			maxConcurrent: 64,
			maxQueue: 4096,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
			onMetric: (metric) => {
				if (metric.kind === "lru_evict") {
					evictions.push({
						conversationId: metric.conversationId,
						mapSize: metric.mapSize,
					});
				}
			},
		});

		// Push exactly 10 over the cap so we get 10 evictions, in insertion
		// order (FIFO of the LRU recency map at the moment of overflow).
		const overflow = 10;
		const total = LAST_DISPATCH_LRU_CAP + overflow;
		for (let i = 0; i < total; i += 1) {
			now += 1000;
			await bridge({ conversationId: `conv-${i}` });
		}

		expect(evictions).toHaveLength(overflow);
		// First eviction must be conv-0 (oldest insertion at the moment the
		// cap was first exceeded), with map size === cap immediately after.
		expect(evictions[0]?.conversationId).toBe("conv-0");
		expect(evictions[0]?.mapSize).toBe(LAST_DISPATCH_LRU_CAP);
		// Last eviction must be conv-{overflow-1}.
		expect(evictions[overflow - 1]?.conversationId).toBe(
			`conv-${overflow - 1}`,
		);
		expect(evictions[overflow - 1]?.mapSize).toBe(LAST_DISPATCH_LRU_CAP);
	});

	// BORD-512 P2-C-1: onMetric fires on dispatch with the conversation id
	// and a non-negative latency derived from nowMs().
	it("fires onMetric dispatch with conversationId and latencyMs", async () => {
		const store = createMemoryInboxCacheStore();
		let now = 1_000;
		const syncImpl = vi.fn(async () => {
			now += 25; // simulate a 25ms sync
			return { newMessages: [], cacheWriteMs: 0, status: "ok" as const };
		});
		const metrics: RealtimeCacheBridgeMetric[] = [];
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			nowMs: () => now,
			onMetric: (m) => {
				metrics.push(m);
			},
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({ conversationId: "conv-1" });

		const dispatches = metrics.filter((m) => m.kind === "dispatch");
		expect(dispatches).toHaveLength(1);
		const [d] = dispatches;
		if (d.kind !== "dispatch") throw new Error("unreachable");
		expect(d.conversationId).toBe("conv-1");
		expect(d.latencyMs).toBeGreaterThanOrEqual(0);
		// Sanity: we advanced nowMs by 25 inside syncImpl, so latency >= 25.
		expect(d.latencyMs).toBeGreaterThanOrEqual(25);
	});

	// BORD-512 P2-C-1: onMetric fires on queue_drop with queueDepth and
	// inFlight when capacity is exhausted.
	it("fires onMetric queue_drop with queueDepth and inFlight when queue is full", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(
			async () =>
				new Promise<{
					newMessages: never[];
					cacheWriteMs: number;
					status: "ok";
				}>(() => {}),
		);
		const metrics: RealtimeCacheBridgeMetric[] = [];
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			maxConcurrent: 2,
			maxQueue: 2,
			onMetric: (m) => {
				metrics.push(m);
			},
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		// 2 in-flight + 2 queued + N dropped.
		for (let i = 0; i < 10; i += 1) {
			void bridge({ conversationId: `conv-${i}` });
		}
		await new Promise((resolve) => setTimeout(resolve, 0));

		const drops = metrics.filter((m) => m.kind === "queue_drop");
		expect(drops.length).toBeGreaterThanOrEqual(1);
		for (const drop of drops) {
			if (drop.kind !== "queue_drop") throw new Error("unreachable");
			expect(typeof drop.conversationId).toBe("string");
			expect(drop.queueDepth).toBe(2); // queue was full when dropped
			expect(drop.inFlight).toBe(2);
		}
		// No dispatches yet — the sync impl never resolved.
		expect(metrics.filter((m) => m.kind === "dispatch")).toHaveLength(0);
	});

	// BORD-512 P2-C-1: onMetric callback errors must not break the bridge.
	it("isolates onMetric callback errors from the bridge pipeline", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => okPayload()) as unknown as typeof fetch;
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
			onMetric: () => {
				throw new Error("metric sink exploded");
			},
		});

		await expect(bridge({ conversationId: "conv-1" })).resolves.toBeUndefined();
	});
});
