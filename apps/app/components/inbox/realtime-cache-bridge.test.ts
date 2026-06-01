// BORD-513 Phase 4: realtime-cache bridge tests.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryInboxCacheStore } from "../../lib/inbox-cache/memory-store";
import {
	bridgeRealtimeBroadcastsToCache,
	LAST_DISPATCH_LRU_CAP,
	type RealtimeCacheBridgeMetric,
} from "./realtime-cache-bridge";

const cacheMessage = (overrides: Record<string, unknown> = {}) => ({
	id: "msg-direct-1",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	body: "direct payload body",
	createdAt: "2026-05-31T10:00:00.000Z",
	...overrides,
});

const cacheConversation = (overrides: Record<string, unknown> = {}) => ({
	id: "conv-direct-1",
	assignmentStatus: "unassigned",
	status: "open",
	queue: "general",
	unreadCount: 1,
	lastMessageAt: "2026-05-31T10:00:00.000Z",
	updatedAt: "2026-05-31T10:00:01.000Z",
	contact: { id: "contact-1", name: "Customer" },
	...overrides,
});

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
	it("applies direct message payloads without falling back to syncImpl", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		const metrics: RealtimeCacheBridgeMetric[] = [];
		const onCacheChanged = vi.fn();
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			payloadDirectEnabled: true,
			onMetric: (metric) => metrics.push(metric),
			onCacheChanged,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({
			conversationId: "conv-direct-1",
			message: cacheMessage({ id: "msg-direct-1" }),
		});

		expect(syncImpl).not.toHaveBeenCalled();
		const messages = await store.getConversationMessages({
			...SCOPE,
			conversationId: "conv-direct-1",
		});
		expect(messages).toHaveLength(1);
		expect(messages[0]?.messageId).toBe("msg-direct-1");
		expect(messages[0]?.raw.body).toBe("direct payload body");
		expect(onCacheChanged).toHaveBeenCalledTimes(1);
		expect(onCacheChanged.mock.calls[0][0]).toBe("conv-direct-1");
		expect(onCacheChanged.mock.calls[0][1]).toMatchObject({
			status: "ok",
			newMessages: [{ id: "msg-direct-1" }],
		});
		const dispatch = metrics.find((metric) => metric.kind === "dispatch");
		if (!dispatch || dispatch.kind !== "dispatch") {
			throw new Error("expected dispatch metric");
		}
		expect(dispatch.payloadPresent).toBe(true);
		expect(dispatch.payloadApplied).toBe(true);
		expect(dispatch.fallbackUsed).toBe(false);
		expect(dispatch.syncStatus).toBe("ok");
		expect(dispatch.outcome).toBe("ok");
	});

	it("applies direct conversation payloads without falling back to syncImpl", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			payloadDirectEnabled: true,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({
			conversationId: "conv-direct-1",
			conversation: cacheConversation({ unreadCount: 3 }),
		});

		expect(syncImpl).not.toHaveBeenCalled();
		const conversations = await store.getConversations(SCOPE);
		expect(conversations).toHaveLength(1);
		expect(conversations[0]?.conversationId).toBe("conv-direct-1");
		expect(conversations[0]?.unreadCount).toBe(3);
	});

	it("falls back to syncImpl when the direct payload is absent", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		const metrics: RealtimeCacheBridgeMetric[] = [];
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			onMetric: (metric) => metrics.push(metric),
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({ conversationId: "conv-fallback-1" });

		expect(syncImpl).toHaveBeenCalledTimes(1);
		const dispatch = metrics.find((metric) => metric.kind === "dispatch");
		if (!dispatch || dispatch.kind !== "dispatch") {
			throw new Error("expected dispatch metric");
		}
		expect(dispatch.payloadPresent).toBe(false);
		expect(dispatch.payloadApplied).toBe(false);
		expect(dispatch.fallbackUsed).toBe(true);
		expect(dispatch.syncStatus).toBe("ok");
	});

	it("falls back to syncImpl when direct payload apply fails", async () => {
		const store = createMemoryInboxCacheStore();
		const syncCalls: Array<{ conversationId: string }> = [];
		const syncImpl = vi.fn(async (input: { conversationId: string }) => {
			syncCalls.push({ conversationId: input.conversationId });
			return {
				newMessages: [],
				cacheWriteMs: 0,
				status: "ok" as const,
			};
		});
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			payloadDirectEnabled: true,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({
			conversationId: "conv-fallback-2",
			message: { body: "missing id" },
		});

		expect(syncImpl).toHaveBeenCalledTimes(1);
		expect(syncCalls).toEqual([{ conversationId: "conv-fallback-2" }]);
	});

	it("falls back to syncImpl instead of writing a message payload scoped to another conversation", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			payloadDirectEnabled: true,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({
			conversationId: "conv-a",
			message: cacheMessage({
				id: "msg-cross-conv",
				conversationId: "conv-b",
			}),
		});

		expect(syncImpl).toHaveBeenCalledTimes(1);
		await expect(
			store.getConversationMessages({ ...SCOPE, conversationId: "conv-a" }),
		).resolves.toHaveLength(0);
		await expect(
			store.getConversationMessages({ ...SCOPE, conversationId: "conv-b" }),
		).resolves.toHaveLength(0);
	});

	it("falls back to syncImpl instead of writing a conversation payload scoped to another workspace", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			payloadDirectEnabled: true,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({
			conversationId: "conv-direct-1",
			conversation: cacheConversation({
				id: "conv-direct-1",
				workspaceId: "other-workspace",
			}),
		});

		expect(syncImpl).toHaveBeenCalledTimes(1);
		await expect(store.getConversations(SCOPE)).resolves.toHaveLength(0);
	});

	it("coalesces direct-payload debounce bursts into one trailing fallback sync", async () => {
		const store = createMemoryInboxCacheStore();
		let now = 1_000;
		const pendingFallbackResolvers: Array<() => void> = [];
		const syncImpl = vi.fn(async () => {
			await new Promise<void>((resolve) => {
				pendingFallbackResolvers.push(resolve);
			});
			return { newMessages: [], cacheWriteMs: 0, status: "ok" as const };
		});
		const metrics: RealtimeCacheBridgeMetric[] = [];
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			payloadDirectEnabled: true,
			nowMs: () => now,
			onMetric: (metric) => metrics.push(metric),
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		await bridge({
			conversationId: "conv-burst",
			message: cacheMessage({ id: "msg-burst-1" }),
		});
		now += 10;
		const second = bridge({
			conversationId: "conv-burst",
			message: cacheMessage({ id: "msg-burst-2" }),
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(syncImpl).toHaveBeenCalledTimes(1);

		// A third direct payload in the same burst should NOT enqueue a
		// second fallback while the first trailing fallback is pending.
		now += 10;
		await bridge({
			conversationId: "conv-burst",
			message: cacheMessage({ id: "msg-burst-3" }),
		});
		expect(syncImpl).toHaveBeenCalledTimes(1);

		pendingFallbackResolvers.shift()?.();
		await second;

		const messages = await store.getConversationMessages({
			...SCOPE,
			conversationId: "conv-burst",
		});
		expect(messages.map((message) => message.messageId)).toEqual([
			"msg-burst-1",
		]);
		const dispatches = metrics.filter((metric) => metric.kind === "dispatch");
		expect(dispatches).toHaveLength(2);
		const fallback = dispatches[1];
		if (!fallback || fallback.kind !== "dispatch") {
			throw new Error("expected fallback dispatch metric");
		}
		expect(fallback.payloadPresent).toBe(false);
		expect(fallback.payloadApplied).toBe(false);
		expect(fallback.fallbackUsed).toBe(true);
		expect(fallback.syncStatus).toBe("ok");
	});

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

	// BORD-781 P2-C-2: dispatch metric carries queueWaitMs + syncMs + outcome
	// in addition to the legacy latencyMs. queueWaitMs is the time the
	// lambda spent behind the semaphore; syncMs is the duration of the
	// syncImpl call itself.
	it("emits dispatch metric with queueWaitMs + syncMs + outcome=ok on success", async () => {
		const store = createMemoryInboxCacheStore();
		let now = 1_000;
		const syncImpl = vi.fn(async () => {
			now += 30; // simulate a 30ms sync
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
		expect(d.outcome).toBe("ok");
		expect(d.payloadPresent).toBe(false);
		expect(d.payloadApplied).toBe(false);
		expect(d.fallbackUsed).toBe(true);
		expect(d.syncStatus).toBe("ok");
		// Cold path: queue was empty so wait should be 0 (or 1 due to
		// our nowMs increments inside syncImpl).
		expect(d.queueWaitMs).toBe(0);
		expect(d.syncMs).toBeGreaterThanOrEqual(30);
		expect(d.latencyMs).toBe(d.queueWaitMs + d.syncMs);
	});

	it("emits dispatch metric with outcome=error when syncImpl throws", async () => {
		const store = createMemoryInboxCacheStore();
		const syncImpl = vi.fn(async () => {
			throw new Error("simulated network failure");
		});
		const metrics: RealtimeCacheBridgeMetric[] = [];
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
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
		expect(d.outcome).toBe("error");
		expect(d.payloadPresent).toBe(false);
		expect(d.payloadApplied).toBe(false);
		expect(d.fallbackUsed).toBe(true);
		expect(d.syncStatus).toBe("network-error");
		expect(d.queueWaitMs).toBeGreaterThanOrEqual(0);
		expect(d.syncMs).toBeGreaterThanOrEqual(0);
	});

	// BORD-781 P2-C-2: queueWaitMs is non-zero when the lambda actually
	// waits behind the semaphore.
	it("reports non-zero queueWaitMs when lambdas wait behind the semaphore", async () => {
		const store = createMemoryInboxCacheStore();
		let now = 1_000;
		const pendingResolvers: Array<() => void> = [];
		const syncImpl = vi.fn(async () => {
			await new Promise<void>((resolve) => {
				pendingResolvers.push(resolve);
			});
			return { newMessages: [], cacheWriteMs: 0, status: "ok" as const };
		});
		const metrics: RealtimeCacheBridgeMetric[] = [];
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			nowMs: () => now,
			maxConcurrent: 1,
			maxQueue: 8,
			onMetric: (m) => {
				metrics.push(m);
			},
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		// Fire 2 events; the second one queues behind the first.
		const e1 = bridge({ conversationId: "conv-1" });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(pendingResolvers).toHaveLength(1);
		const e2 = bridge({ conversationId: "conv-2" });
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Advance time so the queued lambda will measure wait time.
		now += 100;
		// Resolve the first sync; the queued one will start now (after
		// the 100ms wall-clock advance).
		pendingResolvers.shift()?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		// Resolve the second sync and drain.
		pendingResolvers.shift()?.();
		await Promise.all([e1, e2]);

		const dispatches = metrics.filter((m) => m.kind === "dispatch");
		expect(dispatches).toHaveLength(2);
		const second = dispatches[1];
		if (!second || second.kind !== "dispatch") throw new Error("unreachable");
		// The queued event should have waited at least the 100ms we advanced.
		expect(second.queueWaitMs).toBeGreaterThanOrEqual(100);
		expect(second.outcome).toBe("ok");
	});

	// BORD-781 P2-C-2: dispose() drains pending lambdas so callers
	// awaiting `bridge({...})` don't hang, and aborts in-flight syncs
	// via the wrapped fetchImpl signal.
	it("dispose() drains pending lambdas without invoking syncImpl", async () => {
		const store = createMemoryInboxCacheStore();
		const pendingResolvers: Array<() => void> = [];
		const syncImpl = vi.fn(async () => {
			await new Promise<void>((resolve) => {
				pendingResolvers.push(resolve);
			});
			return { newMessages: [], cacheWriteMs: 0, status: "ok" as const };
		});
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			maxConcurrent: 2,
			maxQueue: 16,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		// Saturate in-flight (2) + queue 5 more.
		const events: Promise<void>[] = [];
		for (let i = 0; i < 7; i += 1) {
			events.push(bridge({ conversationId: `conv-${i}` }));
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
		// Should have 2 in-flight (syncImpl called twice) and 5 queued.
		expect(syncImpl).toHaveBeenCalledTimes(2);

		expect(bridge.disposed).toBe(false);
		bridge.dispose();
		expect(bridge.disposed).toBe(true);

		// Resolve the 2 in-flight (post-dispose they should still finish).
		pendingResolvers.shift()?.();
		pendingResolvers.shift()?.();
		await Promise.all(events);

		// syncImpl was only called for the 2 in-flight lambdas — the 5
		// queued ones never ran.
		expect(syncImpl).toHaveBeenCalledTimes(2);
	});

	it("dispose() aborts in-flight fetches via AbortSignal threading", async () => {
		const store = createMemoryInboxCacheStore();
		let receivedSignal: AbortSignal | undefined;
		const fetchImpl = vi.fn(async (_url, init?: RequestInit) => {
			receivedSignal = init?.signal ?? undefined;
			// Reject immediately if the signal is already aborted (e.g.
			// the second pass after dispose). Otherwise hang until abort.
			if (init?.signal?.aborted) {
				throw new DOMException("aborted", "AbortError");
			}
			await new Promise<void>((_resolve, reject) => {
				if (init?.signal) {
					init.signal.addEventListener("abort", () => {
						reject(new DOMException("aborted", "AbortError"));
					});
				}
			});
			return okPayload();
		}) as unknown as typeof fetch;
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
		});

		// Kick off a sync but don't await — it would hang.
		const pending = bridge({ conversationId: "conv-1" });
		// Let the lambda start so fetchImpl gets called.
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(receivedSignal).toBeDefined();
		expect(receivedSignal?.aborted).toBe(false);

		bridge.dispose();
		expect(receivedSignal?.aborted).toBe(true);

		// The bridge swallows the AbortError; the outer promise resolves.
		await expect(pending).resolves.toBeUndefined();
	});

	it("dispose() ignores subsequent events (no syncImpl call)", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => okPayload()) as unknown as typeof fetch;
		const syncImpl = vi.fn(async () => ({
			newMessages: [],
			cacheWriteMs: 0,
			status: "ok" as const,
		}));
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
			syncImpl:
				syncImpl as unknown as typeof import("../../lib/inbox-cache/conversation-sync")["syncConversationMessages"],
		});

		bridge.dispose();
		await bridge({ conversationId: "conv-1" });
		await bridge({ conversationId: "conv-2" });

		expect(syncImpl).not.toHaveBeenCalled();
	});

	it("dispose() is idempotent", async () => {
		const store = createMemoryInboxCacheStore();
		const fetchImpl = vi.fn(async () => okPayload()) as unknown as typeof fetch;
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
		});

		bridge.dispose();
		expect(() => bridge.dispose()).not.toThrow();
		expect(bridge.disposed).toBe(true);
	});

	// BORD-781 P2-C-2: when dispose() fires mid-flight, the in-flight
	// sync's `onCacheChanged` callback must NOT fire — the host has
	// already torn down its consumers and reading from a disposed scope
	// is the data-sovereignty regression we're guarding against.
	it("dispose() suppresses onCacheChanged for in-flight syncs that resolve post-dispose", async () => {
		const store = createMemoryInboxCacheStore();
		let resolveFetch: ((value: Response) => void) | undefined;
		// First call hangs (we hold the resolver). Subsequent calls
		// resolve immediately so the sync completes its passes after
		// dispose triggers abort.
		let callCount = 0;
		const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
			callCount += 1;
			// On the second pass after dispose, the signal is already
			// aborted; reject so fetchMessagesPage returns {error}.
			if (init?.signal?.aborted) {
				throw new DOMException("aborted", "AbortError");
			}
			if (callCount === 1) {
				return new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				});
			}
			return okPayload();
		}) as unknown as typeof fetch;
		const onCacheChanged = vi.fn();
		const bridge = bridgeRealtimeBroadcastsToCache({
			...SCOPE,
			store,
			fetchImpl,
			onCacheChanged,
		});

		const pending = bridge({ conversationId: "conv-1" });
		await new Promise((resolve) => setTimeout(resolve, 0));
		bridge.dispose();
		// Now resolve the hanging fetch (post-dispose).
		resolveFetch?.(okPayload());
		await pending;

		expect(onCacheChanged).not.toHaveBeenCalled();
	});
});
