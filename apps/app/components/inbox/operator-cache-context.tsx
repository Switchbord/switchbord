"use client";

import { useCallback, useMemo, useRef } from "react";
import type { CachedOperatorInfo } from "@/lib/inbox-cache";
import {
	clearCachedOperators,
	getCachedOperators,
	getInboxCacheStore,
	isIndexedDBAvailable,
	replaceCachedOperators,
} from "@/lib/inbox-cache";

interface OperatorCacheContextValue {
	readonly readCachedOperators: () => Promise<CachedOperatorInfo[]>;
	readonly replaceCachedOperators: (
		operators: readonly Omit<CachedOperatorInfo, "cachedAt">[],
	) => Promise<void>;
	readonly clearCachedOperators: () => Promise<void>;
}

interface OperatorCacheScopeInput {
	readonly workspaceId?: string | null;
	readonly cacheOwnerId?: string | null;
}

export const OperatorCacheProvider = ({
	children,
}: OperatorCacheScopeInput & {
	readonly children: React.ReactNode;
}) => <>{children}</>;

export const useOperatorCache = ({
	workspaceId,
	cacheOwnerId,
}: OperatorCacheScopeInput = {}): OperatorCacheContextValue => {
	// BORD-512/BORD-513 P1: storeRef stays as a stable per-mount handle,
	// but the underlying instance is now the tab-wide singleton from
	// getInboxCacheStore() so we share state with every other inbox
	// helper / hook / bridge.
	const storeRef = useRef<ReturnType<typeof getInboxCacheStore> | null>(null);
	const getStore = useCallback(() => {
		if (!isIndexedDBAvailable()) return null;
		storeRef.current ??= getInboxCacheStore();
		return storeRef.current;
	}, []);

	const readCachedOperators = useCallback(async () => {
		const store = getStore();
		if (!store || !workspaceId || !cacheOwnerId) return [];
		return getCachedOperators({ store, workspaceId, cacheOwnerId });
	}, [cacheOwnerId, getStore, workspaceId]);

	const replaceCachedOperatorList = useCallback(
		async (operators: readonly Omit<CachedOperatorInfo, "cachedAt">[]) => {
			const store = getStore();
			if (!store || !workspaceId || !cacheOwnerId) return;
			await replaceCachedOperators({
				store,
				workspaceId,
				cacheOwnerId,
				operators,
			});
		},
		[cacheOwnerId, getStore, workspaceId],
	);

	const clearCachedOperatorList = useCallback(async () => {
		const store = getStore();
		if (!store || !workspaceId || !cacheOwnerId) return;
		await clearCachedOperators({ store, workspaceId, cacheOwnerId });
	}, [cacheOwnerId, getStore, workspaceId]);

	return useMemo<OperatorCacheContextValue>(
		() => ({
			readCachedOperators,
			replaceCachedOperators: replaceCachedOperatorList,
			clearCachedOperators: clearCachedOperatorList,
		}),
		[readCachedOperators, replaceCachedOperatorList, clearCachedOperatorList],
	);
};
