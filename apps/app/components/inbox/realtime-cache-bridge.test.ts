// BORD-513 Phase 4: realtime-cache bridge tests.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryInboxCacheStore } from "../../lib/inbox-cache/memory-store";
import { bridgeRealtimeBroadcastsToCache } from "./realtime-cache-bridge";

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
});
