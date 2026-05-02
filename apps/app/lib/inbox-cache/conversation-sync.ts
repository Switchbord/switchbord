// BORD-512 / BORD-513: pure module that delta-syncs the selected
// conversation's messages from the network into the local cache, and
// (BORD-513) reconciles status mutations on already-cached rows via
// the new updatedAfter API contract from PR #976.
//
// Client-only. Importing this file from a server route is unsafe — it
// reaches into the browser cache and uses crypto.subtle for the
// divergence hash.

import type { Message } from "@repo/domain";
import {
	getLatestMessageWatermark,
	getLatestUpdatedWatermark,
	setLatestUpdatedWatermark,
	upsertMessages,
} from "./messages";
import type { InboxCacheStore } from "./types";

export type SyncConversationMessagesMode =
	| "delta"
	| "status-reconcile"
	| "both";

export interface SyncConversationMessagesInput {
	readonly workspaceId: string;
	readonly cacheOwnerId: string;
	readonly conversationId: string;
	readonly store: InboxCacheStore;
	readonly fetchImpl?: typeof fetch;
	readonly since?: { readonly createdAt: string; readonly id: string } | null;
	readonly limit?: number;
	// BORD-513: which sync passes to run. Defaults to "both" — first the
	// createdAt-based delta pass, then the updatedAfter-based status
	// reconcile pass.
	readonly mode?: SyncConversationMessagesMode;
}

export type SyncStatus =
	| "ok"
	| "no-watermark"
	| "network-error"
	| "not-modified"
	| "skipped";

export interface SyncConversationMessagesResult {
	readonly newMessages: readonly Message[];
	readonly cacheWriteMs: number;
	readonly status: SyncStatus;
}

interface MessagesPagePayload {
	readonly messages?: readonly Message[];
	readonly pageInfo?: {
		readonly hasMoreBefore?: boolean;
		readonly latestWatermark?: {
			readonly createdAt: string;
			readonly id: string;
		} | null;
		// BORD-513: server-provided high-water mark over messages.updated_at
		// for the response window. Used by the cache to advance the
		// status-reconcile cursor without re-scanning local rows.
		readonly latestUpdatedWatermark?: {
			readonly updatedAt: string;
			readonly id: string;
		} | null;
	};
}

const DEFAULT_LIMIT = 200;

const buildSyncUrl = (
	conversationId: string,
	cursor:
		| { kind: "delta"; after: { createdAt: string; id: string } }
		| { kind: "status"; updatedAfter: { updatedAt: string; id: string } }
		| { kind: "none" },
	limit: number,
): string => {
	const params = new URLSearchParams({ limit: String(limit) });
	if (cursor.kind === "delta") {
		params.set("afterCreatedAt", cursor.after.createdAt);
		params.set("afterId", cursor.after.id);
	} else if (cursor.kind === "status") {
		// Server enforces mutual exclusion with after/before; we only set
		// updatedAfter+updatedAfterId here.
		params.set("updatedAfter", cursor.updatedAfter.updatedAt);
		params.set("updatedAfterId", cursor.updatedAfter.id);
	}
	return `/api/inbox/conversations/${encodeURIComponent(
		conversationId,
	)}/messages?${params.toString()}`;
};

const nowMs = () =>
	typeof performance !== "undefined" && typeof performance.now === "function"
		? performance.now()
		: Date.now();

interface PassContext {
	readonly workspaceId: string;
	readonly cacheOwnerId: string;
	readonly conversationId: string;
	readonly store: InboxCacheStore;
	readonly fetchImpl: typeof fetch;
	readonly limit: number;
}

const fetchMessagesPage = async (
	url: string,
	fetchImpl: typeof fetch,
): Promise<MessagesPagePayload | { error: "network" }> => {
	let response: Response;
	try {
		response = await fetchImpl(url, { cache: "no-store" });
	} catch {
		return { error: "network" };
	}
	if (!response.ok) {
		return { error: "network" };
	}
	try {
		return (await response.json()) as MessagesPagePayload;
	} catch {
		return { error: "network" };
	}
};

const runDeltaPass = async (
	ctx: PassContext,
	explicitSince: { createdAt: string; id: string } | null,
): Promise<SyncConversationMessagesResult> => {
	let watermark = explicitSince;
	if (!watermark) {
		try {
			const cached = await getLatestMessageWatermark({
				store: ctx.store,
				workspaceId: ctx.workspaceId,
				cacheOwnerId: ctx.cacheOwnerId,
				conversationId: ctx.conversationId,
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

	const url = buildSyncUrl(
		ctx.conversationId,
		watermark ? { kind: "delta", after: watermark } : { kind: "none" },
		ctx.limit,
	);
	const payload = await fetchMessagesPage(url, ctx.fetchImpl);
	if ("error" in payload) {
		// 4xx/5xx and JSON failures are swallowed: the React state still
		// has the network-served conversation envelope from
		// refreshConversations, and the next sync attempt will retry.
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
			store: ctx.store,
			workspaceId: ctx.workspaceId,
			cacheOwnerId: ctx.cacheOwnerId,
			conversationId: ctx.conversationId,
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

const runStatusReconcilePass = async (
	ctx: PassContext,
): Promise<SyncConversationMessagesResult> => {
	// Prefer the persisted updatedAfter watermark from sync_state. If
	// that's missing (e.g. first ever status-reconcile pass), fall back
	// to the createdAt watermark so we don't re-scan the entire history.
	let updatedCursor: { updatedAt: string; id: string } | null = null;
	try {
		const persisted = await getLatestUpdatedWatermark({
			store: ctx.store,
			workspaceId: ctx.workspaceId,
			cacheOwnerId: ctx.cacheOwnerId,
			conversationId: ctx.conversationId,
		});
		if (persisted) {
			updatedCursor = {
				updatedAt: persisted.updatedAt,
				id: persisted.messageId,
			};
		}
	} catch {
		updatedCursor = null;
	}

	if (!updatedCursor) {
		try {
			const created = await getLatestMessageWatermark({
				store: ctx.store,
				workspaceId: ctx.workspaceId,
				cacheOwnerId: ctx.cacheOwnerId,
				conversationId: ctx.conversationId,
			});
			if (created) {
				// Bootstrap: use createdAt as the first updatedAfter cursor.
				// Server semantics: rows where updated_at > X OR (= X AND id > Y).
				updatedCursor = {
					updatedAt: created.createdAt,
					id: created.messageId,
				};
			}
		} catch {
			updatedCursor = null;
		}
	}

	const url = buildSyncUrl(
		ctx.conversationId,
		updatedCursor
			? { kind: "status", updatedAfter: updatedCursor }
			: { kind: "none" },
		ctx.limit,
	);

	const payload = await fetchMessagesPage(url, ctx.fetchImpl);
	if ("error" in payload) {
		// Status-reconcile failures are *defensively* swallowed: the
		// delta pass may have already succeeded for this call and the
		// React state is still backed by refreshConversations.
		return { newMessages: [], cacheWriteMs: 0, status: "network-error" };
	}

	const messages = payload.messages ?? [];
	const latestUpdated = payload.pageInfo?.latestUpdatedWatermark ?? null;

	let cacheWriteMs = 0;
	if (messages.length > 0) {
		const writeStart = nowMs();
		try {
			await upsertMessages({
				store: ctx.store,
				workspaceId: ctx.workspaceId,
				cacheOwnerId: ctx.cacheOwnerId,
				conversationId: ctx.conversationId,
				messages: messages as unknown as readonly Record<string, unknown>[],
			});
			cacheWriteMs = nowMs() - writeStart;
		} catch {
			return {
				newMessages: messages,
				cacheWriteMs: nowMs() - writeStart,
				status: "network-error",
			};
		}
	}

	if (latestUpdated) {
		try {
			await setLatestUpdatedWatermark({
				store: ctx.store,
				workspaceId: ctx.workspaceId,
				cacheOwnerId: ctx.cacheOwnerId,
				conversationId: ctx.conversationId,
				watermark: {
					updatedAt: latestUpdated.updatedAt,
					messageId: latestUpdated.id,
				},
			});
		} catch {
			// Persisting the watermark is best-effort; the next pass will
			// re-derive from cached rows or the previous watermark.
		}
	}

	if (messages.length === 0) {
		return {
			newMessages: [],
			cacheWriteMs: 0,
			status: updatedCursor ? "not-modified" : "no-watermark",
		};
	}

	return {
		newMessages: messages,
		cacheWriteMs,
		status: "ok",
	};
};

const combineResults = (
	a: SyncConversationMessagesResult,
	b: SyncConversationMessagesResult,
): SyncConversationMessagesResult => {
	// De-dupe by message id, preferring the most recent (b) representation
	// so status mutations from the reconcile pass win over delta-pass rows.
	const byId = new Map<string, Message>();
	for (const message of a.newMessages) byId.set(message.id, message);
	for (const message of b.newMessages) byId.set(message.id, message);
	return {
		newMessages: Array.from(byId.values()),
		cacheWriteMs: a.cacheWriteMs + b.cacheWriteMs,
		status: pickStatus(a.status, b.status),
	};
};

// Status precedence when combining two passes: ok > not-modified >
// no-watermark > network-error > skipped. We surface the strongest
// signal from either pass.
const STATUS_RANK: Record<SyncStatus, number> = {
	ok: 5,
	"not-modified": 4,
	"no-watermark": 3,
	"network-error": 2,
	skipped: 1,
};

const pickStatus = (a: SyncStatus, b: SyncStatus): SyncStatus =>
	STATUS_RANK[a] >= STATUS_RANK[b] ? a : b;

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
		mode = "both",
	} = input;

	if (!fetchImpl) {
		return { newMessages: [], cacheWriteMs: 0, status: "skipped" };
	}

	const ctx: PassContext = {
		workspaceId,
		cacheOwnerId,
		conversationId,
		store,
		fetchImpl,
		limit,
	};

	if (mode === "delta") {
		return runDeltaPass(ctx, input.since ?? null);
	}
	if (mode === "status-reconcile") {
		return runStatusReconcilePass(ctx);
	}

	const delta = await runDeltaPass(ctx, input.since ?? null);
	const reconcile = await runStatusReconcilePass(ctx);
	return combineResults(delta, reconcile);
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
