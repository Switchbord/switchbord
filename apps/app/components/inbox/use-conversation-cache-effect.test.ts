// BORD-558: tests for the selection-time inbox-cache effect.
// Covers: refreshConversations passthrough, flag gating, cache hit/miss
// metrics, delta+reconcile sync ordering, write-ms emission, re-read
// after delta, shadow-mode divergence + 60s throttle, stale-token
// cancellation when the conversation switches mid-flight, null guards,
// and ref memoization across parent re-renders.

import type { Message } from "@repo/domain";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	dropMessagesBefore,
	mergeMessagesPreservingLocal,
	resolveSelectedThreadMessages,
} from "@/components/inbox-workspace-helpers";
import {
	createMemoryInboxCacheStore,
	MemoryInboxCacheStore,
} from "@/lib/inbox-cache/memory-store";
import {
	getConversationMessagesFromCache,
	upsertMessages,
} from "@/lib/inbox-cache/messages";
import type { InboxCacheStore } from "@/lib/inbox-cache/types";
import { _internals as cachedConversationInternals } from "@/lib/inbox-cache/use-cached-conversation";

const getInboxCacheFlagsMock = vi.hoisted(() =>
	vi.fn(() => ({
		enabled: true,
		metrics: false,
		bridgeEnabled: false,
		bridgePayloadDirect: false,
		liveQuery: false,
	})),
);

const captureInboxPerformanceMock = vi.hoisted(() => vi.fn());
// Inbox cache telemetry goes through the PostHog facade in @/lib/posthog.
const posthogCaptureMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/posthog", () => ({
	posthog: { capture: posthogCaptureMock },
}));

vi.mock("@/lib/inbox-cache/flags", () => ({
	getInboxCacheFlags: getInboxCacheFlagsMock,
}));

vi.mock("@/lib/inbox-performance", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/inbox-performance")>();
	return {
		...actual,
		captureInboxPerformance: captureInboxPerformanceMock,
	};
});

import { useConversationCacheEffect } from "./use-conversation-cache-effect";

const SCOPE = {
	workspaceId: "ws-1",
	cacheOwnerId: "owner-1",
	conversationId: "conv-1",
};

const message = (overrides: Partial<Record<string, unknown>> = {}) => ({
	id: "msg-1",
	direction: "inbound",
	deliveryStatus: "delivered",
	sendMode: "manual",
	authorLabel: "agent",
	body: "hello",
	createdAt: "2026-04-30T10:00:00.000Z",
	updatedAt: "2026-04-30T10:00:00.000Z",
	...overrides,
});

const jsonResponse = (body: unknown): Response =>
	new Response(JSON.stringify(body), {
		status: 200,
		headers: { "content-type": "application/json" },
	});

const emptyDeltaResponse = () =>
	jsonResponse({
		messages: [],
		pageInfo: { latestWatermark: null, latestUpdatedWatermark: null },
	});

interface RenderInputOverrides {
	workspaceId?: string | null;
	cacheOwnerId?: string | null;
	conversationId?: string | null;
	store?: InboxCacheStore;
	fetchImpl?: typeof fetch;
	refreshConversations?: (ids: readonly string[]) => Promise<unknown> | unknown;
	applyOptimisticMessages?: (
		conversationId: string,
		messages: readonly Message[],
		options?: { readonly dropBefore?: string },
	) => void;
	getLifecycleGeneration?: () => number;
	selectedLastMessageAt?: string | null;
	syncRetryDelaysMs?: readonly number[];
}

const renderEffect = (overrides: RenderInputOverrides = {}) => {
	const refreshConversations = overrides.refreshConversations ?? vi.fn();
	const applyOptimisticMessages = overrides.applyOptimisticMessages ?? vi.fn();
	const store = overrides.store ?? createMemoryInboxCacheStore();
	const fetchImpl =
		overrides.fetchImpl ??
		(vi.fn(async () => emptyDeltaResponse()) as unknown as typeof fetch);
	const result = renderHook(
		(props: RenderInputOverrides) =>
			useConversationCacheEffect({
				workspaceId:
					"workspaceId" in props
						? (props.workspaceId ?? null)
						: SCOPE.workspaceId,
				cacheOwnerId:
					"cacheOwnerId" in props
						? (props.cacheOwnerId ?? null)
						: SCOPE.cacheOwnerId,
				conversationId:
					"conversationId" in props
						? (props.conversationId ?? null)
						: SCOPE.conversationId,
				selectedLastMessageAt: props.selectedLastMessageAt,
				refreshConversations:
					props.refreshConversations ?? refreshConversations,
				applyOptimisticMessages:
					props.applyOptimisticMessages ?? applyOptimisticMessages,
				store: props.store ?? store,
				fetchImpl: props.fetchImpl ?? fetchImpl,
				getLifecycleGeneration: props.getLifecycleGeneration,
				syncRetryDelaysMs: props.syncRetryDelaysMs,
			}),
		{ initialProps: overrides },
	);
	return {
		...result,
		store,
		fetchImpl,
		refreshConversations,
		applyOptimisticMessages,
	};
};

describe("useConversationCacheEffect", () => {
	let captureMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		posthogCaptureMock.mockReset();
		captureMock = posthogCaptureMock;
		captureInboxPerformanceMock.mockReset();
		getInboxCacheFlagsMock.mockReset();
		// Default for tests that don't override per-call.
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("calls refreshConversations with [conversationId] on selection (always, regardless of flags)", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: false,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const refresh = vi.fn();
		renderEffect({ refreshConversations: refresh });
		await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
		expect(refresh).toHaveBeenCalledWith(["conv-1"]);
	});

	it("cache disabled: still fetches selected-thread history and applies network messages", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: false,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
			expect(String(url)).toContain(
				"/api/inbox/conversations/conv-1/messages?limit=200",
			);
			return jsonResponse({
				messages: [
					message({
						id: "server-1",
						body: "from server 1",
						createdAt: "2026-05-18T10:00:00.000Z",
					}),
					message({
						id: "server-2",
						body: "from server 2",
						createdAt: "2026-05-18T10:01:00.000Z",
					}),
				],
				pageInfo: {
					latestWatermark: {
						createdAt: "2026-05-18T10:01:00.000Z",
						id: "server-2",
					},
					latestUpdatedWatermark: null,
				},
			});
		}) as unknown as typeof fetch;
		const apply = vi.fn();

		renderEffect({ fetchImpl, applyOptimisticMessages: apply });

		await waitFor(() => expect(apply).toHaveBeenCalled());
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(apply.mock.calls.at(-1)?.[0]).toBe("conv-1");
		expect(apply.mock.calls.at(-1)?.[1].map((m: Message) => m.id)).toEqual([
			"server-1",
			"server-2",
		]);
		expect(captureMock).toHaveBeenCalledWith(
			"inbox_thread_direct_network_apply",
			expect.objectContaining({
				reason: "cache_disabled",
				workspace_id: "ws-1",
			}),
		);
		const directApplyPayload = captureMock.mock.calls.find(
			(call) => call[0] === "inbox_thread_direct_network_apply",
		)?.[1] as Record<string, unknown>;
		expect(directApplyPayload).toEqual({
			message_count_bucket: "1-10",
			reason: "cache_disabled",
			workspace_id: "ws-1",
		});

		// BORD-995: keep existing fetch/apply marks + allowlisted thread_hydrated
		// + path companion thread_hydrated_network.
		expect(captureInboxPerformanceMock).toHaveBeenCalledWith(
			"inbox_thread_direct_fetch",
			expect.objectContaining({
				phase: "direct_network",
				total_ms: expect.any(Number),
				fetch_ms: expect.any(Number),
			}),
		);
		expect(captureInboxPerformanceMock).toHaveBeenCalledWith(
			"inbox_thread_state_apply",
			expect.objectContaining({
				phase: "direct_network",
				duration_ms: expect.any(Number),
			}),
		);
		expect(captureInboxPerformanceMock).toHaveBeenCalledWith(
			"thread_hydrated",
			expect.objectContaining({
				phase: "direct_network",
				total_ms: expect.any(Number),
			}),
		);
		expect(captureInboxPerformanceMock).toHaveBeenCalledWith(
			"thread_hydrated_network",
			expect.objectContaining({
				total_ms: expect.any(Number),
			}),
		);
		// Cold direct path must NOT claim a warm cache_paint.
		expect(
			captureInboxPerformanceMock.mock.calls.some(
				(call) => call[0] === "cache_paint",
			),
		).toBe(false);
	});

	it("cache disabled: ignores stale network history after conversation switches", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: false,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const pending: Array<(value: Response) => void> = [];
		const fetchImpl = vi.fn(
			() => new Promise<Response>((resolve) => pending.push(resolve)),
		) as unknown as typeof fetch;
		const apply = vi.fn();

		const { rerender } = renderHook(
			(props: { conversationId: string }) =>
				useConversationCacheEffect({
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: props.conversationId,
					refreshConversations: vi.fn(),
					applyOptimisticMessages: apply,
					store: createMemoryInboxCacheStore(),
					fetchImpl,
				}),
			{ initialProps: { conversationId: "conv-A" } },
		);

		await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
		rerender({ conversationId: "conv-B" });
		await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));

		await act(async () => {
			pending[0]?.(
				jsonResponse({
					messages: [message({ id: "stale-A", body: "STALE" })],
					pageInfo: { latestWatermark: null, latestUpdatedWatermark: null },
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(apply).not.toHaveBeenCalledWith(
			"conv-A",
			expect.arrayContaining([expect.objectContaining({ id: "stale-A" })]),
		);
	});

	it("cache hit: applies cached messages via applyOptimisticMessages and emits inbox_cache_hit", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({
					id: "cached-1",
					body: "hi",
					createdAt: "2026-04-30T09:59:00.000Z",
				}),
			],
		});
		const apply = vi.fn();
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		renderEffect({ store, applyOptimisticMessages: apply, fetchImpl });

		await waitFor(() => expect(apply).toHaveBeenCalled());
		expect(apply.mock.calls[0][0]).toBe("conv-1");
		expect(apply.mock.calls[0][1]).toHaveLength(1);
		expect(apply.mock.calls[0][1][0].id).toBe("cached-1");

		await waitFor(() =>
			expect(captureMock).toHaveBeenCalledWith(
				"inbox_cache_hit",
				expect.objectContaining({ workspace_id: "ws-1" }),
			),
		);

		// BORD-995: warm path emits allowlisted RUM boot marks (nav-start total_ms).
		await waitFor(() =>
			expect(captureInboxPerformanceMock).toHaveBeenCalledWith(
				"cache_paint",
				expect.objectContaining({
					total_ms: expect.any(Number),
					message_count_bucket: expect.any(String),
				}),
			),
		);
		expect(captureInboxPerformanceMock).toHaveBeenCalledWith(
			"thread_hydrated",
			expect.objectContaining({
				phase: "cache",
				total_ms: expect.any(Number),
			}),
		);
		expect(captureInboxPerformanceMock).toHaveBeenCalledWith(
			"thread_hydrated_cache",
			expect.objectContaining({
				total_ms: expect.any(Number),
			}),
		);
	});

	it("cache miss: emits inbox_cache_miss with workspace_id", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		renderEffect({ fetchImpl });
		await waitFor(() =>
			expect(captureMock).toHaveBeenCalledWith(
				"inbox_cache_miss",
				expect.objectContaining({ workspace_id: "ws-1" }),
			),
		);
	});

	it("calls syncConversationMessages with mode='delta' first, then mode='status-reconcile'", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const calls: string[] = [];
		const fetchImpl = vi.fn(async (url: string) => {
			calls.push(url);
			return emptyDeltaResponse();
		}) as unknown as typeof fetch;
		renderEffect({ fetchImpl });
		await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
		// First call is delta (no afterCreatedAt b/c empty cache, but no
		// updatedAfter either) — second is status-reconcile (no
		// updatedAfter b/c watermark not yet persisted, but distinguishable
		// only by call order). Either way, the *order* is what we assert.
		expect(calls[0]).not.toContain("updatedAfter=");
		// Second call is the reconcile pass — by construction of the
		// effect (delta then status-reconcile).
		expect(calls).toHaveLength(2);
	});

	it("retries a failed selection sync so the thread is not left with a hole", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		let failuresLeft = 2;
		const fetchImpl = vi.fn(async () => {
			if (failuresLeft > 0) {
				failuresLeft -= 1;
				return new Response("unavailable", { status: 503 });
			}
			return jsonResponse({
				messages: [message({ id: "msg-from-retry" })],
				pageInfo: {
					hasMoreBefore: false,
					latestWatermark: null,
					latestUpdatedWatermark: null,
				},
			});
		}) as unknown as typeof fetch;

		renderEffect({ store, fetchImpl, syncRetryDelaysMs: [10, 10] });

		await waitFor(async () => {
			const cached = await store.getConversationMessages(SCOPE);
			expect(cached.map((record) => record.messageId)).toEqual([
				"msg-from-retry",
			]);
		});
	});

	it("a thread far behind shows the latest window, not old rows above a gap (thread state included)", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		const at = (minute: number) =>
			`2026-12-01T${String(10 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00+00:00`;
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "old-0", createdAt: at(0) }),
				message({ id: "old-1", createdAt: at(1) }),
			],
		});
		// The server always has more after the cursor (more than five pages
		// behind); the latest window is new-300 … new-302.
		let pagedRows = 0;
		const fetchImpl = vi.fn(async (url: string) => {
			if (url.includes("afterCreatedAt=")) {
				pagedRows += 1;
				return jsonResponse({
					messages: [
						message({ id: `paged-${pagedRows}`, createdAt: at(1 + pagedRows) }),
					],
					pageInfo: { hasMoreBefore: false, hasMoreAfter: true },
				});
			}
			if (url.includes("updatedAfter=")) {
				return jsonResponse({
					messages: [],
					pageInfo: { hasMoreBefore: false, hasMoreAfter: false },
				});
			}
			return jsonResponse({
				messages: [300, 301, 302].map((minute) =>
					message({ id: `new-${minute}`, createdAt: at(minute) }),
				),
				pageInfo: {
					hasMoreBefore: true,
					hasMoreAfter: false,
					latestUpdatedWatermark: { updatedAt: at(302), id: "new-302" },
				},
			});
		}) as unknown as typeof fetch;

		// Thread state as inbox-workspace keeps it: it only grows, except
		// for `dropBefore`.
		let threadState: readonly Message[] = [];
		const applyOptimisticMessages = vi.fn(
			(
				_conversationId: string,
				messages: readonly Message[],
				options?: { readonly dropBefore?: string },
			) => {
				const base = options?.dropBefore
					? dropMessagesBefore(threadState, options.dropBefore)
					: threadState;
				threadState = mergeMessagesPreservingLocal(base, messages);
			},
		);

		renderEffect({ store, fetchImpl, applyOptimisticMessages });

		await waitFor(() =>
			expect(applyOptimisticMessages).toHaveBeenCalledWith(
				SCOPE.conversationId,
				[],
				{ dropBefore: at(300) },
			),
		);
		await waitFor(async () => {
			const cached = (
				await getConversationMessagesFromCache({ store, ...SCOPE })
			).map((record) => cachedConversationInternals.recordToMessage(record));
			const rendered = resolveSelectedThreadMessages({
				cacheEnabled: true,
				liveQueryEnabled: false,
				liveConversationId: SCOPE.conversationId,
				selectedConversationId: SCOPE.conversationId,
				liveMessages: cached,
				selectedMessages: threadState,
			});
			expect(rendered.map((entry) => entry.id)).toEqual([
				"new-300",
				"new-301",
				"new-302",
			]);
		});
	});

	it("stops retrying once the conversation is no longer selected", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const urls: string[] = [];
		const fetchImpl = vi.fn(async (url: string) => {
			urls.push(url);
			return new Response("unavailable", { status: 503 });
		}) as unknown as typeof fetch;

		const { unmount } = renderEffect({ fetchImpl, syncRetryDelaysMs: [40] });
		await waitFor(() => expect(urls.length).toBeGreaterThanOrEqual(2));
		unmount();
		const callsAtUnmount = urls.length;
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(urls).toHaveLength(callsAtUnmount);
	});

	it("emits inbox_cache_write_ms when sync writes new messages", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		let call = 0;
		const fetchImpl = vi.fn(async () => {
			call += 1;
			if (call === 1) {
				return jsonResponse({
					messages: [
						message({
							id: "new-1",
							createdAt: "2026-04-30T10:00:00.000Z",
						}),
					],
					pageInfo: {
						latestWatermark: {
							createdAt: "2026-04-30T10:00:00.000Z",
							id: "new-1",
						},
						latestUpdatedWatermark: null,
					},
				});
			}
			return emptyDeltaResponse();
		}) as unknown as typeof fetch;
		renderEffect({ fetchImpl });
		await waitFor(() =>
			expect(captureMock).toHaveBeenCalledWith(
				"inbox_cache_write_ms",
				expect.objectContaining({ workspace_id: "ws-1" }),
			),
		);
	});

	it("re-reads cache and re-applies after delta if cache had hits and delta brought new messages", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({
					id: "cached-1",
					body: "old",
					createdAt: "2026-04-30T09:59:00.000Z",
				}),
			],
		});
		let call = 0;
		const fetchImpl = vi.fn(async () => {
			call += 1;
			if (call === 1) {
				return jsonResponse({
					messages: [
						message({
							id: "delta-1",
							body: "fresh",
							createdAt: "2026-04-30T10:00:00.000Z",
						}),
					],
					pageInfo: {
						latestWatermark: {
							createdAt: "2026-04-30T10:00:00.000Z",
							id: "delta-1",
						},
						latestUpdatedWatermark: null,
					},
				});
			}
			return emptyDeltaResponse();
		}) as unknown as typeof fetch;
		const apply = vi.fn();
		renderEffect({ store, fetchImpl, applyOptimisticMessages: apply });
		// First applyOptimisticMessages is the cache-hit pass with 1
		// row; the second is the post-delta re-read with 2 rows.
		await waitFor(() =>
			expect(apply.mock.calls.length).toBeGreaterThanOrEqual(2),
		);
		const lastCall = apply.mock.calls[apply.mock.calls.length - 1];
		expect(lastCall[0]).toBe("conv-1");
		expect(lastCall[1].map((m: Message) => m.id).sort()).toEqual([
			"cached-1",
			"delta-1",
		]);
	});

	it("shadow mode (metrics on, enabled off): emits inbox_cache_divergence on hash mismatch", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: false,
			metrics: true,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		// One row in cache; network returns a *different* row → hashes
		// must differ → divergence emitted.
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "cached-1", createdAt: "2026-04-30T10:00:00.000Z" }),
			],
		});

		// First two calls are sync passes (delta + reconcile, both empty).
		// Third call is the shadow-mode network fetch.
		let call = 0;
		const fetchImpl = vi.fn(async () => {
			call += 1;
			if (call <= 2) return emptyDeltaResponse();
			return jsonResponse({
				messages: [
					{
						id: "network-1",
						createdAt: "2026-04-30T10:00:00.000Z",
						deliveryStatus: "delivered",
					},
				],
			});
		}) as unknown as typeof fetch;
		renderEffect({ store, fetchImpl });
		await waitFor(() =>
			expect(captureMock).toHaveBeenCalledWith(
				"inbox_cache_divergence",
				expect.objectContaining({ workspace_id: "ws-1" }),
			),
		);
	});

	it("shadow mode: throttles divergence emit to 1 per 60s per conversation", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: false,
			metrics: true,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const buildStore = async () => {
			const store = createMemoryInboxCacheStore();
			await upsertMessages({
				store,
				...SCOPE,
				messages: [
					message({ id: "cached-1", createdAt: "2026-04-30T10:00:00.000Z" }),
				],
			});
			return store;
		};
		const store = await buildStore();

		const fetchImpl = vi.fn(async (url: string) => {
			if (
				typeof url === "string" &&
				url.includes("/api/inbox/conversations/")
			) {
				if (
					url.includes("limit=200") &&
					!url.includes("afterCreatedAt") &&
					!url.includes("updatedAfter")
				) {
					// Shadow-mode network fetch — return a divergent set.
					return jsonResponse({
						messages: [
							{
								id: "network-1",
								createdAt: "2026-04-30T10:00:00.000Z",
								deliveryStatus: "delivered",
							},
						],
					});
				}
			}
			return emptyDeltaResponse();
		}) as unknown as typeof fetch;

		const { unmount } = renderEffect({ store, fetchImpl });
		await waitFor(() =>
			expect(
				captureMock.mock.calls.filter((c) => c[0] === "inbox_cache_divergence")
					.length,
			).toBe(1),
		);

		// Capture the count and unmount → re-mount within 60s window.
		const firstDivergenceCount = captureMock.mock.calls.filter(
			(c) => c[0] === "inbox_cache_divergence",
		).length;
		expect(firstDivergenceCount).toBe(1);

		// Re-render the same hook with the same conversation. Since the
		// throttle map is per-component-instance (a useRef), unmount
		// + new renderHook would reset it. To exercise the throttle we
		// instead trigger another effect run by toggling an unrelated
		// scope value back and forth.
		unmount();

		// Verify throttle by direct property access: render a fresh hook
		// with the same conversation/store and a *fresh* divergent
		// response — the new hook instance has its own ref so it WILL
		// emit. This is the documented semantics ("per conversation",
		// not "per browser tab").
		// Instead, exercise throttle within a single instance: drive
		// the effect twice via a re-render that re-runs the effect.
		const fetchImpl2 = vi.fn(async () =>
			jsonResponse({
				messages: [
					{
						id: "network-2",
						createdAt: "2026-04-30T10:01:00.000Z",
						deliveryStatus: "delivered",
					},
				],
			}),
		) as unknown as typeof fetch;
		const store2 = await buildStore();
		const { rerender } = renderHook(
			(props: { conversationId: string }) =>
				useConversationCacheEffect({
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: props.conversationId,
					refreshConversations: vi.fn(),
					applyOptimisticMessages: vi.fn(),
					store: store2,
					fetchImpl: fetchImpl2,
				}),
			{ initialProps: { conversationId: "conv-1" } },
		);
		await waitFor(() => {
			const totalDivergence = captureMock.mock.calls.filter(
				(c) => c[0] === "inbox_cache_divergence",
			).length;
			// New instance → first divergence emits.
			expect(totalDivergence).toBeGreaterThanOrEqual(2);
		});
		const afterFirst = captureMock.mock.calls.filter(
			(c) => c[0] === "inbox_cache_divergence",
		).length;

		// Switch the conversation away and back — same hook instance,
		// same conv-1 → throttle (60s) must suppress the second emit.
		rerender({ conversationId: "conv-2" });
		// Drain microtasks for conv-2 (cache miss, no divergence anyway).
		await new Promise((r) => setTimeout(r, 20));
		rerender({ conversationId: "conv-1" });
		await new Promise((r) => setTimeout(r, 50));

		const afterSecond = captureMock.mock.calls.filter(
			(c) => c[0] === "inbox_cache_divergence",
		).length;
		// Throttle: no additional divergence event in <60s for conv-1.
		expect(afterSecond).toBe(afterFirst);
	});

	it("stale token: switching conversation mid-flight cancels writes from prior selection", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			workspaceId: SCOPE.workspaceId,
			cacheOwnerId: SCOPE.cacheOwnerId,
			conversationId: "conv-A",
			messages: [
				message({
					id: "cached-A",
					body: "A",
					createdAt: "2026-04-30T09:00:00.000Z",
				}),
			],
		});
		await upsertMessages({
			store,
			workspaceId: SCOPE.workspaceId,
			cacheOwnerId: SCOPE.cacheOwnerId,
			conversationId: "conv-B",
			messages: [
				message({
					id: "cached-B",
					body: "B",
					createdAt: "2026-04-30T09:30:00.000Z",
				}),
			],
		});

		// Slow fetch we resolve manually.
		const pending: Array<(value: Response) => void> = [];
		const fetchImpl = vi.fn(
			() => new Promise<Response>((resolve) => pending.push(resolve)),
		) as unknown as typeof fetch;
		const apply = vi.fn();

		const { rerender } = renderHook(
			(props: { conversationId: string }) =>
				useConversationCacheEffect({
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: props.conversationId,
					refreshConversations: vi.fn(),
					applyOptimisticMessages: apply,
					store,
					fetchImpl,
				}),
			{ initialProps: { conversationId: "conv-A" } },
		);

		// Wait for the cache-hit application for conv-A.
		await waitFor(() =>
			expect(apply.mock.calls.some((c) => c[0] === "conv-A")).toBe(true),
		);
		const beforeSwitch = apply.mock.calls.length;

		// Switch to conv-B. The pending fetch for conv-A is still
		// unresolved — once we resolve it, requestTokenRef should
		// reject the result.
		rerender({ conversationId: "conv-B" });
		await waitFor(() =>
			expect(apply.mock.calls.some((c) => c[0] === "conv-B")).toBe(true),
		);

		// Now resolve the stale fetch for conv-A with delta payload.
		await act(async () => {
			pending[0]?.(
				jsonResponse({
					messages: [
						message({
							id: "stale-delta-A",
							body: "STALE",
							createdAt: "2026-04-30T11:00:00.000Z",
						}),
					],
					pageInfo: {
						latestWatermark: {
							createdAt: "2026-04-30T11:00:00.000Z",
							id: "stale-delta-A",
						},
						latestUpdatedWatermark: null,
					},
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		// No additional apply with conversationId="conv-A" should
		// have arrived after the switch.
		const conversationsAppliedAfterSwitch = apply.mock.calls
			.slice(beforeSwitch)
			.map((c) => c[0]);
		expect(conversationsAppliedAfterSwitch).not.toContain("conv-A");
	});

	it("no-op when conversationId is null", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const refresh = vi.fn();
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		const apply = vi.fn();
		renderEffect({
			conversationId: null,
			refreshConversations: refresh,
			fetchImpl,
			applyOptimisticMessages: apply,
		});
		await new Promise((r) => setTimeout(r, 30));
		expect(refresh).not.toHaveBeenCalled();
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(apply).not.toHaveBeenCalled();
	});

	it("applies fetched messages directly when IndexedDB re-read returns empty (write failure fallback)", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		class EmptyReadAfterWriteStore extends MemoryInboxCacheStore {
			override async getConversationMessages() {
				return [];
			}
		}
		const store = new EmptyReadAfterWriteStore();
		const fetchImpl = vi.fn(async (_url: RequestInfo | URL) => {
			const url = String(_url);
			if (url.includes("/messages")) {
				return jsonResponse({
					messages: [
						message({
							id: "net-msg-1",
							body: "hello from network",
							createdAt: "2026-05-13T10:00:00.000Z",
						}),
						message({
							id: "net-msg-2",
							body: "second message",
							createdAt: "2026-05-13T10:01:00.000Z",
						}),
					],
					pageInfo: {
						latestWatermark: {
							createdAt: "2026-05-13T10:01:00.000Z",
							id: "net-msg-2",
						},
						latestUpdatedWatermark: null,
					},
				});
			}
			return emptyDeltaResponse();
		}) as unknown as typeof fetch;

		const apply = vi.fn();
		renderEffect({ store, fetchImpl, applyOptimisticMessages: apply });

		await waitFor(() => expect(apply).toHaveBeenCalled());
		const lastCall = apply.mock.calls[apply.mock.calls.length - 1];
		expect(lastCall[0]).toBe("conv-1");
		const ids = (lastCall[1] as Message[]).map((m) => m.id);
		expect(ids).toEqual(["net-msg-1", "net-msg-2"]);
		expect(captureMock).toHaveBeenCalledWith(
			"inbox_thread_cache_read_empty_after_write",
			expect.objectContaining({ workspace_id: "ws-1" }),
		);
		const emptyReadPayload = captureMock.mock.calls.find(
			(call) => call[0] === "inbox_thread_cache_read_empty_after_write",
		)?.[1] as Record<string, unknown>;
		expect(emptyReadPayload).toEqual({
			message_count_bucket: "1-10",
			workspace_id: "ws-1",
		});
	});

	// BORD-512/BORD-513 P1: selection-effect freshness gate. If
	// sync_state.lastSyncedAt is within SELECTION_FRESHNESS_MS (5s)
	// we skip the delta + status-reconcile passes and treat the
	// cached set as authoritative.
	it("skips delta+reconcile when sync_state.lastSyncedAt is recent", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({
					id: "cached-1",
					createdAt: "2026-04-30T09:59:00.000Z",
				}),
			],
		});
		// Seed sync_state with both a fresh lastSyncedAt and a
		// latestMessageUpdatedAt watermark — the P1 freshness gate
		// requires the reconcile cursor to be set, not just any row.
		await store.mergeSyncState(SCOPE, {
			latestMessageCreatedAt: "2026-04-30T09:59:00.000Z",
			latestMessageId: "cached-1",
			latestMessageUpdatedAt: "2026-04-30T09:59:00.000Z",
			latestMessageUpdatedId: "cached-1",
		});
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		const apply = vi.fn();
		renderEffect({ store, fetchImpl, applyOptimisticMessages: apply });
		// Let the cache-hit + freshness probe complete.
		await waitFor(() => expect(apply).toHaveBeenCalled());
		// Give any errant network passes a chance to fire.
		await new Promise((r) => setTimeout(r, 30));
		const messageFetches = (
			fetchImpl as unknown as ReturnType<typeof vi.fn>
		).mock.calls.filter((call) =>
			String(call[0]).includes("/api/inbox/conversations/"),
		);
		expect(messageFetches).toHaveLength(0);
		expect(captureMock).toHaveBeenCalledWith(
			"inbox_cache_selection_fresh_skip",
			expect.objectContaining({ workspace_id: "ws-1" }),
		);
	});

	it("bypasses recent freshness skip when selected envelope is newer than the cache watermark", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({
					id: "cached-1",
					createdAt: "2026-04-30T09:59:00.000Z",
				}),
			],
		});
		await store.mergeSyncState(SCOPE, {
			latestMessageCreatedAt: "2026-04-30T09:59:00.000Z",
			latestMessageId: "cached-1",
			latestMessageUpdatedAt: "2026-04-30T09:59:00.000Z",
			latestMessageUpdatedId: "cached-1",
		});
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		renderEffect({
			store,
			fetchImpl,
			selectedLastMessageAt: "2026-04-30T10:00:00.000Z",
		});

		await waitFor(() => {
			const messageFetches = (
				fetchImpl as unknown as ReturnType<typeof vi.fn>
			).mock.calls.filter((call) =>
				String(call[0]).includes("/api/inbox/conversations/"),
			);
			expect(messageFetches.length).toBeGreaterThanOrEqual(1);
		});
		expect(captureMock).not.toHaveBeenCalledWith(
			"inbox_cache_selection_fresh_skip",
			expect.anything(),
		);
	});

	it("runs both passes when sync_state.lastSyncedAt is stale", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({
					id: "cached-1",
					createdAt: "2026-04-30T09:59:00.000Z",
				}),
			],
		});
		// Seed sync_state, then forcibly age it past the 5s gate.
		await store.mergeSyncState(SCOPE, {
			latestMessageCreatedAt: "2026-04-30T09:59:00.000Z",
			latestMessageId: "cached-1",
		});
		// Overwrite lastSyncedAt to a stale timestamp.
		const stale = new Date(Date.now() - 60_000).toISOString();
		// memory store exposes upsertSyncState which fully replaces the row;
		// use mergeSyncState then patch the underlying record via
		// upsertSyncState to flip lastSyncedAt.
		const existing = await store.getSyncStateByConversation(SCOPE);
		if (!existing) throw new Error("sync_state seed missing");
		await store.upsertSyncState({
			...existing,
			lastSyncedAt: stale,
		});
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		renderEffect({ store, fetchImpl });
		await waitFor(() => {
			const messageFetches = (
				fetchImpl as unknown as ReturnType<typeof vi.fn>
			).mock.calls.filter((call) =>
				String(call[0]).includes("/api/inbox/conversations/"),
			);
			expect(messageFetches.length).toBeGreaterThanOrEqual(2);
		});
	});

	it("runs a single reconcile on focus event even when fresh", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({
					id: "cached-1",
					createdAt: "2026-04-30T09:59:00.000Z",
				}),
			],
		});
		// Seed fresh sync_state so the selection path skips its own
		// network passes. The P1 freshness gate requires both
		// lastSyncedAt and latestMessageUpdatedAt (the reconcile cursor)
		// to be set — see the gate's rationale comment.
		await store.mergeSyncState(SCOPE, {
			latestMessageCreatedAt: "2026-04-30T09:59:00.000Z",
			latestMessageId: "cached-1",
			latestMessageUpdatedAt: "2026-04-30T09:59:00.000Z",
			latestMessageUpdatedId: "cached-1",
		});
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		renderEffect({ store, fetchImpl });
		// Wait for the freshness-skip event so we know the initial
		// selection has settled before firing focus.
		await waitFor(() =>
			expect(captureMock).toHaveBeenCalledWith(
				"inbox_cache_selection_fresh_skip",
				expect.objectContaining({ workspace_id: "ws-1" }),
			),
		);
		const beforeFocus = (
			fetchImpl as unknown as ReturnType<typeof vi.fn>
		).mock.calls.filter((call) =>
			String(call[0]).includes("/api/inbox/conversations/"),
		).length;
		// Dispatch a focus event — the top-level useEffect listener
		// should force a single reconcile pass.
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
			await Promise.resolve();
		});
		await waitFor(() => {
			const after = (
				fetchImpl as unknown as ReturnType<typeof vi.fn>
			).mock.calls.filter((call) =>
				String(call[0]).includes("/api/inbox/conversations/"),
			).length;
			expect(after).toBeGreaterThanOrEqual(beforeFocus + 1);
		});
		// Exactly one extra /messages call should have fired (the
		// reconcile pass with updatedAfter). Allow either an
		// updatedAfter call or — if the watermark wasn't set yet —
		// the bare reconcile URL.
		const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls
			.map((call) => String(call[0]))
			.filter((url) => url.includes("/api/inbox/conversations/"));
		expect(calls.length).toBe(beforeFocus + 1);
	});

	it("memoizes refreshConversations and applyOptimisticMessages refs (does not re-run effect on parent re-render)", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: false,
		});
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;
		const store = createMemoryInboxCacheStore();
		const apply = vi.fn();

		// Each render passes a *new* refresh closure (typical parent
		// re-render). Effect must not re-fetch since neither
		// conversation nor scope changed.
		const { rerender } = renderHook(
			(props: { tag: number }) =>
				useConversationCacheEffect({
					...SCOPE,
					refreshConversations: vi.fn(() => props.tag),
					applyOptimisticMessages: apply,
					store,
					fetchImpl,
				}),
			{ initialProps: { tag: 1 } },
		);

		await waitFor(() =>
			expect(
				(fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
			).toBe(2),
		);
		const fetchCallsAfterFirst = (
			fetchImpl as unknown as ReturnType<typeof vi.fn>
		).mock.calls.length;

		// Re-render twice with new closures but identical scope.
		rerender({ tag: 2 });
		rerender({ tag: 3 });
		// Drain microtasks.
		await new Promise((r) => setTimeout(r, 30));
		expect(
			(fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
		).toBe(fetchCallsAfterFirst);
	});

	// BORD-784 P2-E: integration test for the lifecycle generation race.
	//
	// The freshness-probe race documented in `docs/plans/2026-05-23-
	// inbox-cache-hardening-handoff.md` §3.2 is what motivated the
	// generation counter introduced in P2-B (#1340). The unit tests
	// in `use-cache-lifecycle.test.ts` confirm the counter increments
	// correctly on each clear. This test exercises the OTHER side of
	// the contract: that `useConversationCacheEffect.isCurrent()`
	// actually consumes the counter and bails before applying any
	// post-await results when the counter has advanced.
	//
	// Without the generation fence:
	// - A selection effect starts a delta sync that takes 50ms.
	// - Mid-flight, `clearWorkspaceCache` fires (auth change / workspace
	//   switch / user switch).
	// - The selection effect's post-await `applyOptimisticMessages`
	//   call would write the old-scope result into the just-cleared
	//   renderer state.
	//
	// With the fence (this PR validates):
	// - `isCurrent()` captures the generation at the start of the
	//   async chain.
	// - When the counter advances mid-flight, `isCurrent()` returns
	//   false on the post-await guard.
	// - `applyOptimisticMessages` is NOT called with the stale
	//   result, so the renderer state stays clean.
	//
	// NOTE on cache-write semantics: the cache write inside
	// `syncConversationMessages` itself runs BEFORE the post-await
	// `isCurrent()` check fires, so a fenced sync still upserts
	// messages into the store. That's a separate, deeper race
	// covered by BORD-783 (P2-D) and the bridge dispose work in
	// BORD-781 (P2-C-2). This test exercises ONLY the renderer
	// fence — what `useConversationCacheEffect.isCurrent()`
	// actually protects today.
	it("does not call applyOptimisticMessages after a mid-flight lifecycle generation bump (BORD-784)", async () => {
		// Generation counter controlled by the test. We start at 0 and
		// bump it to 1 after the sync starts but before it resolves.
		let generation = 0;
		const getLifecycleGeneration = vi.fn(() => generation);

		const applyOptimisticMessages = vi.fn();

		// Slow fetch — 50ms delay simulates a real network round-trip
		// so we have a clear "mid-flight" window to advance the
		// generation counter from outside the React tree.
		let resolveFetch: ((value: Response) => void) | null = null;
		const fetchImpl = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		) as unknown as typeof fetch;

		const store = createMemoryInboxCacheStore();
		// Seed the cache with one message so `applyOptimisticMessages`
		// would be called from the cache-hit path AND from the
		// post-sync re-read path. We want to confirm neither fires
		// with stale-generation results.
		await upsertMessages({
			store,
			workspaceId: SCOPE.workspaceId,
			cacheOwnerId: SCOPE.cacheOwnerId,
			conversationId: SCOPE.conversationId,
			messages: [message({ id: "msg-cached", body: "from cache" })],
		});

		renderEffect({
			fetchImpl,
			store,
			applyOptimisticMessages,
			getLifecycleGeneration,
		});

		// Let the cache-hit path apply its synchronous result first.
		// That path runs BEFORE the network sync's await, so its
		// `applyOptimisticMessages` call happens against generation 0
		// and is legitimately applied.
		await waitFor(() => {
			expect(applyOptimisticMessages).toHaveBeenCalled();
		});
		const callsAfterCacheHit = applyOptimisticMessages.mock.calls.length;
		// Reset so we can isolate the post-sync application phase.
		applyOptimisticMessages.mockClear();

		// Sanity: getLifecycleGeneration was captured at the start of
		// the async chain. The implementation may have read it during
		// the cache-hit path AND/OR for the sync path — what matters
		// is that the counter is still 0 here so isCurrent() would
		// be true if the sync resolved right now.
		expect(generation).toBe(0);

		// Bump the lifecycle generation as if `clearWorkspaceCache`
		// just fired from the lifecycle hook. The selection effect's
		// in-flight delta sync is still pending.
		generation = 1;

		// Now resolve the network fetch. Without the fence, the
		// post-await `applyOptimisticMessages` would fire. With the
		// fence, `isCurrent()` returns false and the call is
		// suppressed.
		if (resolveFetch !== null) {
			(resolveFetch as (value: Response) => void)(
				jsonResponse({
					messages: [
						message({ id: "msg-new", body: "from network — should be fenced" }),
					],
					pageInfo: {
						latestWatermark: "2026-05-01T10:00:00.000Z",
						latestUpdatedWatermark: "2026-05-01T10:00:00.000Z",
					},
				}),
			);
		}

		// Drain post-await microtasks deterministically. Using a sequence
		// of `await Promise.resolve()` ticks AND a longer setTimeout
		// absorbs CI variance: a slow runner where the post-await chain
		// (syncConversationMessages → upsertMessages → getConversation-
		// MessagesFromCache) takes >30ms could otherwise produce a false
		// negative. The 100ms fallback is generous; the microtask flush
		// is the primary mechanism.
		for (let i = 0; i < 20; i += 1) {
			await Promise.resolve();
		}
		await new Promise((r) => setTimeout(r, 100));

		// THE INVARIANT: applyOptimisticMessages was NOT called after
		// the generation bump. If this assertion fails, the fence is
		// broken and stale-scope data is leaking into the renderer.
		expect(applyOptimisticMessages).not.toHaveBeenCalled();

		// Cache-hit phase applied N times before the bump; we cleared
		// the mock and the post-sync phase added 0. Sanity check.
		expect(callsAfterCacheHit).toBeGreaterThan(0);
	});

	// BORD-784 P2-E (negative control): with NO generation bump, the
	// hook DOES call applyOptimisticMessages from the post-sync path.
	// This pins the contract from the other direction — without the
	// fence-trigger, behavior is unchanged.
	it("does call applyOptimisticMessages after sync when lifecycle generation is stable (BORD-784 negative control)", async () => {
		const generation = 0;
		const getLifecycleGeneration = vi.fn(() => generation);
		const applyOptimisticMessages = vi.fn();

		const fetchImpl = vi.fn(async () =>
			jsonResponse({
				messages: [message({ id: "msg-new", body: "from network" })],
				pageInfo: {
					latestWatermark: "2026-05-01T10:00:00.000Z",
					latestUpdatedWatermark: "2026-05-01T10:00:00.000Z",
				},
			}),
		) as unknown as typeof fetch;

		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			workspaceId: SCOPE.workspaceId,
			cacheOwnerId: SCOPE.cacheOwnerId,
			conversationId: SCOPE.conversationId,
			messages: [message({ id: "msg-cached", body: "from cache" })],
		});

		renderEffect({
			fetchImpl,
			store,
			applyOptimisticMessages,
			getLifecycleGeneration,
		});

		// Wait for both cache-hit AND post-sync paths to settle.
		// >= 2 calls = cache-hit (1) + post-sync re-read (1+). Verified
		// in adversarial-review mutation tests: this assertion fails if
		// the post-sync apply at use-conversation-cache-effect.ts:347 is
		// disabled, so it genuinely pins the post-sync path is reachable.
		await waitFor(() => {
			expect(applyOptimisticMessages.mock.calls.length).toBeGreaterThanOrEqual(
				2,
			);
		});

		// At least one post-sync call landed because the generation
		// stayed at 0 throughout. Confirms the fence only suppresses
		// when the counter ACTUALLY advances.
		expect(applyOptimisticMessages.mock.calls.length).toBeGreaterThanOrEqual(2);
	});

	// BORD-780 P2-A: with `flags.liveQuery=true`, the selection effect
	// does NOT call applyOptimisticMessages on the cache-hit OR
	// post-sync re-read paths. The thread pane subscribes to the cache
	// directly via useLiveConversationMessages, so the React-state
	// apply becomes redundant. Skipping it keeps `localConversations
	// .messages` empty in the liveQuery world — the whole point of the
	// refactor.
	it("does NOT call applyOptimisticMessages on cache-hit when flags.liveQuery=true (BORD-780)", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: true,
		});
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [message({ id: "cached-1", body: "from cache" })],
		});
		const applyOptimisticMessages = vi.fn();
		const fetchImpl = vi.fn(async () =>
			emptyDeltaResponse(),
		) as unknown as typeof fetch;

		renderEffect({
			store,
			fetchImpl,
			applyOptimisticMessages,
		});

		// Give the cache-hit path a generous window to (incorrectly)
		// call applyOptimisticMessages.
		await new Promise((r) => setTimeout(r, 100));
		expect(applyOptimisticMessages).not.toHaveBeenCalled();
	});

	it("does NOT call applyOptimisticMessages on post-sync re-read when flags.liveQuery=true (BORD-780)", async () => {
		getInboxCacheFlagsMock.mockReturnValue({
			enabled: true,
			metrics: false,
			bridgeEnabled: false,
			bridgePayloadDirect: false,
			liveQuery: true,
		});
		const store = createMemoryInboxCacheStore();
		// Seed the cache so cachedMessages !== null (the predicate that
		// gates the re-read branch).
		await upsertMessages({
			store,
			...SCOPE,
			messages: [message({ id: "cached-1" })],
		});
		const applyOptimisticMessages = vi.fn();
		const fetchImpl = vi.fn(async () =>
			jsonResponse({
				messages: [message({ id: "from-network", body: "new" })],
				pageInfo: {
					latestWatermark: "2026-05-01T10:00:00.000Z",
					latestUpdatedWatermark: "2026-05-01T10:00:00.000Z",
				},
			}),
		) as unknown as typeof fetch;

		renderEffect({
			store,
			fetchImpl,
			applyOptimisticMessages,
		});

		// Drain all post-await ticks.
		for (let i = 0; i < 20; i += 1) {
			await Promise.resolve();
		}
		await new Promise((r) => setTimeout(r, 100));

		expect(applyOptimisticMessages).not.toHaveBeenCalled();
	});
});
