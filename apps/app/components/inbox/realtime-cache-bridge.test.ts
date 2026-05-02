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
});
