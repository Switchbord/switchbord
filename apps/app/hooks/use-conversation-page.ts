"use client";

import type { Conversation } from "@repo/domain";
import { useCallback, useRef, useState } from "react";

const PAGE_SIZE = 100;

const mergeConversations = (
	current: Conversation[],
	incoming: Conversation[],
): Conversation[] => {
	const existingIds = new Set(current.map((c) => c.id));
	const newOnes = incoming.filter((c) => !existingIds.has(c.id));
	return [...current, ...newOnes];
};

export function useConversationPage(initial: Conversation[]) {
	const [conversations, setConversations] = useState(initial);
	const [hasMore, setHasMore] = useState(initial.length >= PAGE_SIZE);
	const [isLoadingMore, setIsLoadingMore] = useState(false);
	const offsetRef = useRef(initial.length);

	const loadMore = useCallback(async () => {
		if (isLoadingMore || !hasMore) return;
		setIsLoadingMore(true);
		try {
			const params = new URLSearchParams({
				limit: String(PAGE_SIZE),
				offset: String(offsetRef.current),
			});
			const res = await fetch(`/api/inbox/conversations?${params.toString()}`, {
				cache: "no-store",
			});
			if (!res.ok) return;
			const data = (await res.json()) as { conversations?: Conversation[] };
			const next = data.conversations ?? [];
			setConversations((prev) => mergeConversations(prev, next));
			offsetRef.current += next.length;
			setHasMore(next.length >= PAGE_SIZE);
		} catch {
			// Ignore load-more failures; user can scroll again to retry
		} finally {
			setIsLoadingMore(false);
		}
	}, [isLoadingMore, hasMore]);

	const resetWithInitial = useCallback((newInitial: Conversation[]) => {
		setConversations(newInitial);
		setHasMore(newInitial.length >= PAGE_SIZE);
		offsetRef.current = newInitial.length;
	}, []);

	return { conversations, hasMore, isLoadingMore, loadMore, resetWithInitial };
}
