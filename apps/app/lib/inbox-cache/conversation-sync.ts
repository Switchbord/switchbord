// BORD-512: pure module that delta-syncs the selected conversation's
// messages from the network into the local cache.
//
// Client-only. Importing this file from a server route is unsafe — it
// reaches into the browser cache and uses crypto.subtle for the
// divergence hash.

import type { Message } from "@repo/domain";
import { getLatestMessageWatermark, upsertMessages } from "./messages";
import type { InboxCacheStore } from "./types";

export interface SyncConversationMessagesInput {
	readonly workspaceId: string;
	readonly cacheOwnerId: string;
	readonly conversationId: string;
	readonly store: InboxCacheStore;
	readonly fetchImpl?: typeof fetch;
	readonly since?: { readonly createdAt: string; readonly id: string } | null;
	readonly limit?: number;
}

export interface SyncConversationMessagesResult {
	readonly newMessages: readonly Message[];
	readonly cacheWriteMs: number;
	readonly status:
		| "ok"
		| "no-watermark"
		| "network-error"
		| "not-modified"
		| "skipped";
}

interface MessagesPagePayload {
	readonly messages?: readonly Message[];
	readonly pageInfo?: {
		readonly hasMoreBefore?: boolean;
		readonly latestWatermark?: {
			readonly createdAt: string;
			readonly id: string;
		} | null;
	};
}

const DEFAULT_LIMIT = 200;

const buildDeltaUrl = (
	conversationId: string,
	after: { createdAt: string; id: string } | null,
	limit: number,
): string => {
	const params = new URLSearchParams({ limit: String(limit) });
	if (after) {
		params.set("afterCreatedAt", after.createdAt);
		params.set("afterId", after.id);
	}
	return `/api/inbox/conversations/${encodeURIComponent(
		conversationId,
	)}/messages?${params.toString()}`;
};

export const syncConversationMessages = async (
	input: SyncConversationMessagesInput,
): Promise<SyncConversationMessagesResult> => {
	const {
		workspaceId,
		cacheOwnerId,
		conversationId,
		store,
		fetchImpl = typeof fetch !== "undefined" ? fetch : undefined,
		limit = DEFAULT_LIMIT,
	} = input;

	if (!fetchImpl) {
		return { newMessages: [], cacheWriteMs: 0, status: "skipped" };
	}

	let watermark = input.since ?? null;
	if (!watermark) {
		try {
			const cached = await getLatestMessageWatermark({
				store,
				workspaceId,
				cacheOwnerId,
				conversationId,
			});
			if (cached) {
				watermark = { createdAt: cached.createdAt, id: cached.messageId };
			}
		} catch {
			// Treat read errors as a cache miss; fall through to no-watermark
			// fetch below so we still serve the network result.
			watermark = null;
		}
	}

	let response: Response;
	try {
		response = await fetchImpl(
			buildDeltaUrl(conversationId, watermark, limit),
			{ cache: "no-store" },
		);
	} catch {
		return { newMessages: [], cacheWriteMs: 0, status: "network-error" };
	}

	if (!response.ok) {
		// 4xx/5xx are swallowed: the React state still has the
		// network-served conversation envelope from refreshConversations,
		// and the next sync attempt will retry.
		return { newMessages: [], cacheWriteMs: 0, status: "network-error" };
	}

	let payload: MessagesPagePayload;
	try {
		payload = (await response.json()) as MessagesPagePayload;
	} catch {
		return { newMessages: [], cacheWriteMs: 0, status: "network-error" };
	}

	const messages = payload.messages ?? [];
	if (messages.length === 0) {
		return {
			newMessages: [],
			cacheWriteMs: 0,
			status: watermark ? "not-modified" : "no-watermark",
		};
	}

	const writeStart = nowMs();
	try {
		await upsertMessages({
			store,
			workspaceId,
			cacheOwnerId,
			conversationId,
			messages: messages as unknown as readonly Record<string, unknown>[],
		});
	} catch {
		// Defensive: a Dexie quota or schema-bump error must not propagate
		// into the React selection effect. The next sync attempt retries.
		return {
			newMessages: messages,
			cacheWriteMs: nowMs() - writeStart,
			status: "network-error",
		};
	}
	return {
		newMessages: messages,
		cacheWriteMs: nowMs() - writeStart,
		status: "ok",
	};
};

// ── divergence hash ─────────────────────────────────────────────────────

// Stable, order-sensitive hash used by the shadow-mode harness to
// compare cache vs. network. We hash `id|createdAt|deliveryStatus`
// joined by newline and run SHA-256 via crypto.subtle when available;
// otherwise fall back to a tiny FNV-1a so unit tests under jsdom (no
// SubtleCrypto in older Node) still pass.

const fingerprintLine = (
	message: Pick<Message, "id" | "createdAt" | "deliveryStatus">,
) => `${message.id}|${message.createdAt}|${message.deliveryStatus}`;

const fnv1a = (input: string): string => {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash =
			(hash +
				((hash << 1) +
					(hash << 4) +
					(hash << 7) +
					(hash << 8) +
					(hash << 24))) >>>
			0;
	}
	return `fnv1a:${hash.toString(16).padStart(8, "0")}`;
};

const subtleSha256 = async (input: string): Promise<string | null> => {
	if (
		typeof globalThis === "undefined" ||
		typeof globalThis.crypto === "undefined" ||
		!globalThis.crypto.subtle ||
		typeof TextEncoder === "undefined"
	) {
		return null;
	}
	try {
		const buffer = await globalThis.crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(input),
		);
		const bytes = Array.from(new Uint8Array(buffer));
		return `sha256:${bytes
			.map((byte) => byte.toString(16).padStart(2, "0"))
			.join("")}`;
	} catch {
		return null;
	}
};

export const hashMessagesForDivergence = async (
	messages: readonly Pick<Message, "id" | "createdAt" | "deliveryStatus">[],
): Promise<string> => {
	const serialized = messages.map(fingerprintLine).join("\n");
	const sha = await subtleSha256(serialized);
	return sha ?? fnv1a(serialized);
};

const nowMs = () =>
	typeof performance !== "undefined" && typeof performance.now === "function"
		? performance.now()
		: Date.now();
