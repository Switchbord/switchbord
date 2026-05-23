// BORD-558: tests for the read-through useCachedConversation hook.
// Covers status transitions, scope isolation, error swallowing, and
// the requestRef stale-fetch guard.

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryInboxCacheStore } from "./memory-store";
import { upsertMessages } from "./messages";
import type { InboxCacheStore } from "./types";
import { useCachedConversation } from "./use-cached-conversation";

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

const seed = async (store: InboxCacheStore, scope = SCOPE, body = "hello") => {
	await upsertMessages({
		store,
		...scope,
		messages: [
			message({ id: "msg-1", body, createdAt: "2026-04-30T10:00:00.000Z" }),
		],
	});
};

// Track defaults to verify memoization in the no-override case.
const defaultStoreFactoryMock = vi.hoisted(() => vi.fn());

vi.mock("./create-store", async () => {
	const actual =
		await vi.importActual<typeof import("./create-store")>("./create-store");
	return {
		...actual,
		// P1: useCachedConversation now resolves via getInboxCacheStore.
		// Tests still cover that path through the same mock entry point.
		getInboxCacheStore: (...args: unknown[]) => {
			defaultStoreFactoryMock(...args);
			return actual.createDefaultInboxCacheStore();
		},
		createDefaultInboxCacheStore: (...args: unknown[]) => {
			defaultStoreFactoryMock(...args);
			return actual.createDefaultInboxCacheStore();
		},
	};
});

describe("useCachedConversation", () => {
	beforeEach(() => {
		defaultStoreFactoryMock.mockClear();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("returns loading on initial render with empty cache", () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useCachedConversation({ ...SCOPE, store }),
		);
		// First synchronous render — the effect has not flushed yet.
		expect(result.current.status).toBe("loading");
		expect(result.current.messages).toBeNull();
		expect(result.current.source).toBeNull();
	});

	it("returns status='miss' when cache is empty for the conversation", async () => {
		const store = createMemoryInboxCacheStore();
		const { result } = renderHook(() =>
			useCachedConversation({ ...SCOPE, store }),
		);
		await waitFor(() => expect(result.current.status).toBe("miss"));
		expect(result.current.messages).toBeNull();
		expect(result.current.source).toBeNull();
	});

	it("returns status='hit' with messages when cache has rows", async () => {
		const store = createMemoryInboxCacheStore();
		await seed(store, SCOPE, "cached body");

		const { result } = renderHook(() =>
			useCachedConversation({ ...SCOPE, store }),
		);
		await waitFor(() => expect(result.current.status).toBe("hit"));
		expect(result.current.source).toBe("cache");
		expect(result.current.messages).toHaveLength(1);
		expect(result.current.messages?.[0]?.id).toBe("msg-1");
		expect(result.current.messages?.[0]?.body).toBe("cached body");
	});

	it("ignores results from a stale fetch when conversationId changes mid-flight", async () => {
		// We construct a slow store whose getConversationMessages resolves
		// only when we tell it to. We render with conv-A, switch to
		// conv-B before A resolves, then resolve A with stale data —
		// requestRef must throw it away.
		const real = createMemoryInboxCacheStore();
		await upsertMessages({
			store: real,
			workspaceId: SCOPE.workspaceId,
			cacheOwnerId: SCOPE.cacheOwnerId,
			conversationId: "conv-A",
			messages: [message({ id: "msg-A", body: "A" })],
		});
		await upsertMessages({
			store: real,
			workspaceId: SCOPE.workspaceId,
			cacheOwnerId: SCOPE.cacheOwnerId,
			conversationId: "conv-B",
			messages: [message({ id: "msg-B", body: "B" })],
		});

		const pending: Array<{
			conversationId: string;
			resolve: (rows: unknown[]) => void;
		}> = [];
		const slowStore: InboxCacheStore = {
			upsertConversations: real.upsertConversations.bind(real),
			upsertMessages: real.upsertMessages.bind(real),
			replaceOperators: real.replaceOperators.bind(real),
			upsertOperators: real.upsertOperators.bind(real),
			upsertSyncState: real.upsertSyncState.bind(real),
			upsertMetadata: real.upsertMetadata.bind(real),
			getConversationMessages: (scope) =>
				new Promise((resolve) => {
					pending.push({
						conversationId: scope.conversationId,
						resolve: resolve as (rows: unknown[]) => void,
					});
				}),
			getMessages: real.getMessages.bind(real),
			getConversations: real.getConversations.bind(real),
			getOperators: real.getOperators.bind(real),
			getMessagesPage: real.getMessagesPage.bind(real),
			getLatestMessageWatermark: real.getLatestMessageWatermark.bind(real),
			getSyncStateByConversation: real.getSyncStateByConversation.bind(real),
			mergeSyncState: real.mergeSyncState.bind(real),
			deleteMessages: real.deleteMessages.bind(real),
			deleteConversations: real.deleteConversations.bind(real),
			deleteSyncStates: real.deleteSyncStates.bind(real),
			clearWorkspace: real.clearWorkspace.bind(real),
			getSnapshot: real.getSnapshot.bind(real),
		};

		const { result, rerender } = renderHook(
			(props: { conversationId: string }) =>
				useCachedConversation({
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: props.conversationId,
					store: slowStore,
				}),
			{ initialProps: { conversationId: "conv-A" } },
		);

		// Wait until the first call is registered.
		await waitFor(() => expect(pending).toHaveLength(1));

		// Switch mid-flight.
		rerender({ conversationId: "conv-B" });
		await waitFor(() => expect(pending).toHaveLength(2));

		// Resolve the stale (conv-A) call with bogus data.
		await act(async () => {
			pending[0].resolve([
				{
					key: "stale",
					scopeKey: "stale",
					conversationKey: "stale",
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: "conv-A",
					messageId: "stale",
					createdAt: "2026-04-30T09:00:00.000Z",
					raw: { id: "stale", body: "STALE" },
				},
			]);
			await Promise.resolve();
		});

		// State should still be loading (not "hit" with stale).
		expect(result.current.messages).toBeNull();
		expect(["loading", "miss"]).toContain(result.current.status);

		// Now resolve conv-B properly.
		await act(async () => {
			pending[1].resolve([
				{
					key: "fresh",
					scopeKey: "fresh",
					conversationKey: "fresh",
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: "conv-B",
					messageId: "msg-B",
					createdAt: "2026-04-30T10:00:00.000Z",
					raw: { id: "msg-B", body: "B" },
				},
			]);
			await Promise.resolve();
		});

		await waitFor(() => expect(result.current.status).toBe("hit"));
		expect(result.current.messages?.[0]?.id).toBe("msg-B");
	});

	it("returns status='miss' when workspaceId is null", async () => {
		const store = createMemoryInboxCacheStore();
		await seed(store);
		const { result } = renderHook(() =>
			useCachedConversation({
				...SCOPE,
				workspaceId: null,
				store,
			}),
		);
		await waitFor(() => expect(result.current.status).toBe("miss"));
		expect(result.current.messages).toBeNull();
	});

	it("returns status='miss' when cacheOwnerId is null", async () => {
		const store = createMemoryInboxCacheStore();
		await seed(store);
		const { result } = renderHook(() =>
			useCachedConversation({
				...SCOPE,
				cacheOwnerId: null,
				store,
			}),
		);
		await waitFor(() => expect(result.current.status).toBe("miss"));
		expect(result.current.messages).toBeNull();
	});

	it("returns status='miss' when enabled=false", async () => {
		const store = createMemoryInboxCacheStore();
		await seed(store);
		const { result } = renderHook(() =>
			useCachedConversation({ ...SCOPE, store, enabled: false }),
		);
		await waitFor(() => expect(result.current.status).toBe("miss"));
		expect(result.current.messages).toBeNull();
	});

	it("swallows store errors and returns status='miss'", async () => {
		const real = createMemoryInboxCacheStore();
		const throwingStore: InboxCacheStore = {
			upsertConversations: real.upsertConversations.bind(real),
			upsertMessages: real.upsertMessages.bind(real),
			replaceOperators: real.replaceOperators.bind(real),
			upsertOperators: real.upsertOperators.bind(real),
			upsertSyncState: real.upsertSyncState.bind(real),
			upsertMetadata: real.upsertMetadata.bind(real),
			getConversationMessages: vi
				.fn()
				.mockRejectedValue(new Error("boom: dexie unavailable")),
			getMessages: real.getMessages.bind(real),
			getConversations: real.getConversations.bind(real),
			getOperators: real.getOperators.bind(real),
			getMessagesPage: real.getMessagesPage.bind(real),
			getLatestMessageWatermark: real.getLatestMessageWatermark.bind(real),
			getSyncStateByConversation: real.getSyncStateByConversation.bind(real),
			mergeSyncState: real.mergeSyncState.bind(real),
			deleteMessages: real.deleteMessages.bind(real),
			deleteConversations: real.deleteConversations.bind(real),
			deleteSyncStates: real.deleteSyncStates.bind(real),
			clearWorkspace: real.clearWorkspace.bind(real),
			getSnapshot: real.getSnapshot.bind(real),
		};

		const { result } = renderHook(() =>
			useCachedConversation({ ...SCOPE, store: throwingStore }),
		);
		await waitFor(() => expect(result.current.status).toBe("miss"));
		expect(result.current.messages).toBeNull();
		expect(result.current.source).toBeNull();
	});

	it("isolates results across workspaceId (does not leak across workspaces)", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			workspaceId: "ws-A",
			cacheOwnerId: SCOPE.cacheOwnerId,
			conversationId: SCOPE.conversationId,
			messages: [message({ id: "msg-A", body: "from A" })],
		});
		// ws-B has no rows for the same conversation id.

		const { result: hookA } = renderHook(() =>
			useCachedConversation({
				workspaceId: "ws-A",
				cacheOwnerId: SCOPE.cacheOwnerId,
				conversationId: SCOPE.conversationId,
				store,
			}),
		);
		const { result: hookB } = renderHook(() =>
			useCachedConversation({
				workspaceId: "ws-B",
				cacheOwnerId: SCOPE.cacheOwnerId,
				conversationId: SCOPE.conversationId,
				store,
			}),
		);

		await waitFor(() => expect(hookA.current.status).toBe("hit"));
		await waitFor(() => expect(hookB.current.status).toBe("miss"));
		expect(hookA.current.messages?.[0]?.body).toBe("from A");
		expect(hookB.current.messages).toBeNull();
	});

	it("memoizes the default store across renders if no store override given", async () => {
		const { rerender } = renderHook(
			(props: { conversationId: string }) =>
				useCachedConversation({
					workspaceId: SCOPE.workspaceId,
					cacheOwnerId: SCOPE.cacheOwnerId,
					conversationId: props.conversationId,
				}),
			{ initialProps: { conversationId: "conv-1" } },
		);
		const firstCallCount = defaultStoreFactoryMock.mock.calls.length;
		expect(firstCallCount).toBeGreaterThanOrEqual(1);

		// Re-render with the same props — useMemo should not re-create the store.
		rerender({ conversationId: "conv-1" });
		rerender({ conversationId: "conv-1" });
		expect(defaultStoreFactoryMock.mock.calls.length).toBe(firstCallCount);

		// And even when scope-y inputs change, the store ref is still
		// stable because the memo key is `options.store`, not the scope.
		rerender({ conversationId: "conv-2" });
		expect(defaultStoreFactoryMock.mock.calls.length).toBe(firstCallCount);
	});
});
