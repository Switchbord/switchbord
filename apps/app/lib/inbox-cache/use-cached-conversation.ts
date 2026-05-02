// BORD-512: read the cached page for the selected conversation as a
// React state hook. Cache-miss returns null + status "miss" so the
// caller can fall back to the existing skeleton; cache-hit returns the
// chronologically-ordered Message[] from Dexie.

import type { Message } from "@repo/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { createDefaultInboxCacheStore } from "./create-store";
import { getConversationMessagesFromCache } from "./messages";
import type {
	InboxCacheMessageRecord,
	InboxCacheStore,
	SerializableRecord,
} from "./types";

export type UseCachedConversationStatus = "loading" | "hit" | "miss";

export interface UseCachedConversationResult {
	readonly messages: readonly Message[] | null;
	readonly status: UseCachedConversationStatus;
	readonly source: "cache" | null;
}

const recordToMessage = (record: InboxCacheMessageRecord): Message => {
	const raw = (record.raw ?? {}) as SerializableRecord;
	const media = record.media ?? (raw.media as SerializableRecord | undefined);
	const message: Message = {
		id: record.messageId,
		direction:
			(typeof raw.direction === "string"
				? (raw.direction as Message["direction"])
				: "outbound") || "outbound",
		deliveryStatus:
			(typeof raw.deliveryStatus === "string"
				? (raw.deliveryStatus as Message["deliveryStatus"])
				: "sent") || "sent",
		sendMode:
			typeof raw.sendMode === "string"
				? (raw.sendMode as Message["sendMode"])
				: undefined,
		authorLabel: typeof raw.authorLabel === "string" ? raw.authorLabel : "",
		body: typeof raw.body === "string" ? raw.body : "",
		createdAt: record.createdAt,
		providerMessageId:
			typeof raw.providerMessageId === "string"
				? raw.providerMessageId
				: undefined,
		templateName:
			typeof raw.templateName === "string" ? raw.templateName : undefined,
		meta:
			raw.meta && typeof raw.meta === "object" && !Array.isArray(raw.meta)
				? (raw.meta as Message["meta"])
				: record.clientMessageId
					? { clientMessageId: record.clientMessageId }
					: undefined,
		media:
			media && typeof media === "object" && !Array.isArray(media)
				? (media as Message["media"])
				: undefined,
	};
	return message;
};

export interface UseCachedConversationOptions {
	readonly workspaceId: string | null | undefined;
	readonly cacheOwnerId: string | null | undefined;
	readonly conversationId: string | null | undefined;
	readonly enabled?: boolean;
	readonly store?: InboxCacheStore;
}

export const useCachedConversation = (
	options: UseCachedConversationOptions,
): UseCachedConversationResult => {
	const { workspaceId, cacheOwnerId, conversationId, enabled = true } = options;
	const store = useMemo(
		() => options.store ?? createDefaultInboxCacheStore(),
		[options.store],
	);
	const requestRef = useRef(0);
	const [state, setState] = useState<UseCachedConversationResult>(() => ({
		messages: null,
		status: "loading",
		source: null,
	}));

	useEffect(() => {
		if (!enabled || !workspaceId || !cacheOwnerId || !conversationId) {
			setState({ messages: null, status: "miss", source: null });
			return;
		}
		const requestId = requestRef.current + 1;
		requestRef.current = requestId;
		setState((prev) => ({ ...prev, status: "loading" }));
		let cancelled = false;
		void getConversationMessagesFromCache({
			store,
			workspaceId,
			cacheOwnerId,
			conversationId,
		})
			.then((records) => {
				if (cancelled || requestRef.current !== requestId) return;
				if (records.length === 0) {
					setState({ messages: null, status: "miss", source: null });
					return;
				}
				const messages = records.map(recordToMessage);
				setState({ messages, status: "hit", source: "cache" });
			})
			.catch(() => {
				if (cancelled || requestRef.current !== requestId) return;
				setState({ messages: null, status: "miss", source: null });
			});
		return () => {
			cancelled = true;
		};
	}, [store, workspaceId, cacheOwnerId, conversationId, enabled]);

	return state;
};

export const _internals = { recordToMessage };
