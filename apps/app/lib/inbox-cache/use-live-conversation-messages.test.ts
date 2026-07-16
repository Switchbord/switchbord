// BORD-780 P2-A: tests for useLiveConversationMessages. Cover initial
// loading→hit/miss transition, re-fire on write, scope isolation,
// unsubscribe on unmount, fallback for legacy stores without the
// subscribe method, and the rAF coalesce path.

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryInboxCacheStore } from "./memory-store";
import { upsertMessages } from "./messages";
import type { InboxCacheStore } from "./types";
import { useLiveConversationMessages } from "./use-live-conversation-messages";

const SCOPE = {
	workspaceId: "ws-1",
	cacheOwnerId: "owner-1",
	conversationId: "conv-1",
};

const OTHER_CONV = { ...SCOPE, conversationId: "conv-2" };
const OTHER_OWNER = { ...SCOPE, cacheOwnerId: "owner-2" };

const message = (overrides: Record<string, unknown> = {}) => ({
	id: "msg-1",
	body: "hello",
	createdAt: "2026-04-29T10:00:00.000Z",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	...overrides,
});

describe("useLiveConversationMessages", () => {
	beforeEach(() => {
		vi.useRealTimers();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("returns loading on initial synchronous render", () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		expect(result.current.status).toBe("loading");
		expect(result.current.messages).toEqual([]);
	});

	it("transitions to status='miss' when the cache is empty", async () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("miss");
		});
		expect(result.current.messages).toEqual([]);
	});

	it("transitions to status='hit' and returns messages when the cache has rows", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [message({ id: "m-1", body: "from cache" })],
		});
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("hit");
		});
		expect(result.current.messages).toHaveLength(1);
		expect(result.current.messages[0]?.id).toBe("m-1");
	});

	it("re-renders when a new message is upserted to the subscribed scope", async () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("miss");
		});

		await act(async () => {
			await upsertMessages({
				store,
				...SCOPE,
				messages: [message({ id: "m-new", body: "from live emit" })],
			});
		});

		await waitFor(() => {
			expect(result.current.status).toBe("hit");
		});
		expect(result.current.messages.map((m) => m.id)).toEqual(["m-new"]);
	});

	it("does NOT re-render when a message is upserted to a different conversation", async () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("miss");
		});

		await act(async () => {
			await upsertMessages({
				store,
				...OTHER_CONV,
				messages: [message({ id: "m-other-conv" })],
			});
		});

		// Give scheduleApply a generous window to (incorrectly) fire.
		await new Promise((r) => setTimeout(r, 50));
		expect(result.current.status).toBe("miss");
		expect(result.current.messages).toEqual([]);
	});

	it("does NOT re-render when a message is upserted to a different owner", async () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("miss");
		});

		await act(async () => {
			await upsertMessages({
				store,
				...OTHER_OWNER,
				messages: [message({ id: "m-other-owner" })],
			});
		});

		await new Promise((r) => setTimeout(r, 50));
		expect(result.current.status).toBe("miss");
	});

	it("unsubscribes on unmount and stops reacting to writes", async () => {
		const store = createMemoryInboxCacheStore();
		const { result, unmount } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("miss");
		});

		unmount();

		// Writes after unmount must NOT throw and must NOT keep firing
		// (which would manifest as a "setState on unmounted component"
		// warning under React 19).
		await expect(
			upsertMessages({
				store,
				...SCOPE,
				messages: [message({ id: "m-post-unmount" })],
			}),
		).resolves.not.toThrow();
	});

	it("falls back to one-shot read when the store has no subscribeToConversationMessages", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [message({ id: "m-legacy", body: "one-shot" })],
		});
		// Wrap the store in a proxy that hides subscribeToConversationMessages
		// to simulate a legacy / partial mock store without losing the
		// other methods (which class-instance spread would).
		const legacyStore = new Proxy(store, {
			get(target, prop, receiver) {
				if (prop === "subscribeToConversationMessages") return undefined;
				const value = Reflect.get(target, prop, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		}) as InboxCacheStore;
		const { result } = renderHook(() =>
			useLiveConversationMessages({
				...SCOPE,
				store: legacyStore,
				coalesce: "sync",
			}),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("hit");
		});
		expect(result.current.messages.map((m) => m.id)).toEqual(["m-legacy"]);
	});

	it("returns status='miss' when disabled, and the subscription is never created", async () => {
		const store = createMemoryInboxCacheStore();
		const subscribeSpy = vi.spyOn(store, "subscribeToConversationMessages");
		const { result } = renderHook(() =>
			useLiveConversationMessages({
				...SCOPE,
				store,
				enabled: false,
				coalesce: "sync",
			}),
		);
		await waitFor(() => {
			expect(result.current.status).toBe("miss");
		});
		expect(subscribeSpy).not.toHaveBeenCalled();
	});

	it("clears state and re-subscribes when conversationId changes", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [message({ id: "m-conv-1" })],
		});
		await upsertMessages({
			store,
			...OTHER_CONV,
			messages: [message({ id: "m-conv-2" })],
		});

		const { result, rerender } = renderHook(
			(props: { conversationId: string }) =>
				useLiveConversationMessages({
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: props.conversationId,
					store,
					coalesce: "sync",
				}),
			{ initialProps: { conversationId: "conv-1" } },
		);
		await waitFor(() => {
			expect(result.current.messages.map((m) => m.id)).toEqual(["m-conv-1"]);
		});

		rerender({ conversationId: "conv-2" });
		// The first render after a scope switch must not expose the previous
		// conversation's cached rows. `inbox-workspace` may consume this hook
		// synchronously before the effect re-subscribes, so stale scope data
		// here can render message bubbles under the wrong selected chat.
		expect(result.current.conversationId).toBe("conv-2");
		expect(result.current.status).toBe("loading");
		expect(result.current.messages).toEqual([]);

		await waitFor(() => {
			expect(result.current.messages.map((m) => m.id)).toEqual(["m-conv-2"]);
		});
	});

	// BORD-812 Step 3: the thread paint path keys off this hook's `status`.
	// A warm cache must transition loading → "hit" (never staying on
	// "loading" or reporting "miss") and expose the messages already in
	// ascending order, so the first paint after open is the full ordered
	// window (no 1→N top-fill reflow).
	it("gates: warm cache resolves loading → 'hit' with the ordered window", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "m-3", createdAt: "2026-04-29T10:03:00.000Z" }),
				message({ id: "m-1", createdAt: "2026-04-29T10:01:00.000Z" }),
				message({ id: "m-2", createdAt: "2026-04-29T10:02:00.000Z" }),
			],
		});
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		// First synchronous frame is still the pre-resolution "loading" status
		// (the renderer no longer swaps to a pulse skeleton on this signal).
		expect(result.current.status).toBe("loading");
		await waitFor(() => {
			expect(result.current.status).toBe("hit");
		});
		// Ordered ascending so the render anchors to the newest at the bottom.
		expect(result.current.messages.map((m) => m.id)).toEqual([
			"m-1",
			"m-2",
			"m-3",
		]);
	});

	// BORD-812 Step 3: a cold cache must resolve to a definitive "miss"
	// quickly (never stuck on "loading"), so the component can fall back to
	// its network fetch / React-state path and materialize the ordered window.
	it("gates: cold cache resolves loading → 'miss' (never stuck loading)", async () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useLiveConversationMessages({ ...SCOPE, store, coalesce: "sync" }),
		);
		expect(result.current.status).toBe("loading");
		await waitFor(() => {
			expect(result.current.status).toBe("miss");
		});
		expect(result.current.messages).toEqual([]);
	});

	it("coalesces multiple bursty writes via requestAnimationFrame (raf mode)", async () => {
		// Stub rAF so the test runs synchronously but still goes through
		// the coalesce branch. Each rAF schedules a microtask to flush.
		const rafCalls: Array<() => void> = [];
		const originalRaf = globalThis.requestAnimationFrame;
		const originalCancelRaf = globalThis.cancelAnimationFrame;
		globalThis.requestAnimationFrame = ((cb: () => void) => {
			rafCalls.push(cb);
			return rafCalls.length as unknown as number;
		}) as typeof requestAnimationFrame;
		globalThis.cancelAnimationFrame = ((_handle: number) => {
			/* no-op */
		}) as typeof cancelAnimationFrame;

		try {
			const store = createMemoryInboxCacheStore();
			const { result } = renderHook(() =>
				useLiveConversationMessages({ ...SCOPE, store, coalesce: "raf" }),
			);
			// Initial: subscribe fires onChange synchronously (initial
			// emit), which calls scheduleApply → enqueues 1 rAF.
			await waitFor(() => {
				expect(rafCalls.length).toBeGreaterThanOrEqual(1);
			});

			// Fire three writes in quick succession before draining rAF.
			await upsertMessages({
				store,
				...SCOPE,
				messages: [message({ id: "burst-1" })],
			});
			await upsertMessages({
				store,
				...SCOPE,
				messages: [message({ id: "burst-2" })],
			});
			await upsertMessages({
				store,
				...SCOPE,
				messages: [message({ id: "burst-3" })],
			});

			// Drain the pending rAFs. Each drained handler may schedule
			// another rAF if there were writes during the read; keep
			// draining until the queue is stable.
			for (let i = 0; i < 10 && rafCalls.length > 0; i += 1) {
				const drained = rafCalls.splice(0, rafCalls.length);
				for (const cb of drained) cb();
				// Let the queued read complete.
				await act(async () => {
					await Promise.resolve();
				});
			}

			expect(result.current.messages.map((m) => m.id).sort()).toEqual(
				["burst-1", "burst-2", "burst-3"].sort(),
			);
		} finally {
			globalThis.requestAnimationFrame = originalRaf;
			globalThis.cancelAnimationFrame = originalCancelRaf;
		}
	});
});
