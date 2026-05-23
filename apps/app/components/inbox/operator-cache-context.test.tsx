import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CachedOperatorInfo } from "@/lib/inbox-cache";
import { useOperatorCache } from "./operator-cache-context";

const cacheState = vi.hoisted(() => ({
	cached: [] as CachedOperatorInfo[],
	writes: [] as Omit<CachedOperatorInfo, "cachedAt">[][],
	clears: 0,
}));

vi.mock("@/lib/inbox-cache", () => ({
	createDefaultInboxCacheStore: () => ({ kind: "store" }),
	getInboxCacheStore: () => ({ kind: "store" }),
	isIndexedDBAvailable: () => true,
	getCachedOperators: vi.fn(() => Promise.resolve(cacheState.cached)),
	replaceCachedOperators: vi.fn(({ operators }) => {
		cacheState.writes.push(operators);
		cacheState.cached = operators.map(
			(operator: Omit<CachedOperatorInfo, "cachedAt">) => ({
				...operator,
				cachedAt: "2026-05-01T12:00:00.000Z",
			}),
		);
		return Promise.resolve();
	}),
	clearCachedOperators: vi.fn(() => {
		cacheState.clears += 1;
		cacheState.cached = [];
		return Promise.resolve();
	}),
}));

describe("OperatorCacheProvider", () => {
	beforeEach(() => {
		cacheState.cached = [];
		cacheState.writes = [];
		cacheState.clears = 0;
	});

	it("returns cached operators before the authoritative roster refresh", async () => {
		cacheState.cached = [cachedOperator("cached", "Cached Operator")];
		const { result } = renderHook(() =>
			useOperatorCache({ workspaceId: "ws-1", cacheOwnerId: "owner-1" }),
		);

		await expect(result.current?.readCachedOperators()).resolves.toMatchObject([
			{ id: "cached", name: "Cached Operator" },
		]);
	});

	it("replaces the cached roster from authoritative refreshes", async () => {
		const { result } = renderHook(() =>
			useOperatorCache({ workspaceId: "ws-1", cacheOwnerId: "owner-1" }),
		);

		await act(async () => {
			await result.current?.replaceCachedOperators([
				operator("fresh", "Fresh Operator"),
			]);
		});

		expect(cacheState.writes.at(-1)?.map((item) => item.id)).toEqual(["fresh"]);
		await expect(result.current?.readCachedOperators()).resolves.toMatchObject([
			{ id: "fresh", name: "Fresh Operator" },
		]);
	});

	it("clears the cached roster on revoked access", async () => {
		cacheState.cached = [cachedOperator("stale", "Stale Operator")];
		const { result } = renderHook(() =>
			useOperatorCache({ workspaceId: "ws-1", cacheOwnerId: "owner-1" }),
		);

		await act(async () => {
			await result.current?.clearCachedOperators();
		});

		expect(cacheState.clears).toBe(1);
		await expect(result.current?.readCachedOperators()).resolves.toEqual([]);
	});
});

const operator = (id: string, name: string) => ({
	id,
	name,
	email: `${id}@example.com`,
	avatar: null,
	role: "agent",
	openConversationCount: 0,
});

const cachedOperator = (id: string, name: string): CachedOperatorInfo => ({
	...operator(id, name),
	cachedAt: "2026-05-01T12:00:00.000Z",
});
