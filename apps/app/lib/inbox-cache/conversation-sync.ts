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
import type { InboxCacheMessageRecord, InboxCacheStore } from "./types";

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
	// Set when the cache dropped its rows older than this created_at: the
	// latest window replaced a cache it could not connect to. Thread state
	// holding older rows must drop them too, or they render above a gap.
	readonly droppedBefore?: string;
}

interface MessagesPagePayload {
	readonly messages?: readonly Message[];
	readonly pageInfo?: {
		readonly hasMoreBefore?: boolean;
		// `after` / `updatedAfter` pages: rows exist past this page.
		readonly hasMoreAfter?: boolean;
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
// Pages one delta or status-reconcile pass reads before it reloads the latest
// window instead (a conversation that changed a lot while closed).
const MAX_SYNC_PAGES = 5;
// A pass waits at most this long for the previous pass on the same
// conversation (a hung request must not block syncing for good).
const SYNC_QUEUE_WAIT_CAP_MS = 20_000;

// The cached thread must be one contiguous run of the conversation: the
// pane renders every cached row in order, so a missing range shows up as a
// jump in time. Each pass below keeps that true:
//   - nothing cached, or the cache is more than MAX_SYNC_PAGES behind: load
//     the latest window (`loadHeadWindow`) and drop cached rows older than it;
//   - delta: rows created after the newest cached row, page by page;
//   - status-reconcile: rows updated after the stored updatedAfter cursor,
//     restricted to the cached window. That pass also brings in rows the
//     delta cannot see: inbound rows carry WhatsApp's send time as
//     created_at, so a message the worker stores late sorts before rows
//     already cached.

const ISO_TIMESTAMP =
	/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/;

// Microseconds since the epoch. Postgres trims trailing zeros from the
// fraction ("…:00.5+00:00", "…:00+00:00"), so neither string order nor
// Date.parse (milliseconds) is exact.
export const timestampToMicros = (value: string): number => {
	const match = ISO_TIMESTAMP.exec(value.trim());
	if (!match) {
		const parsed = Date.parse(value);
		return Number.isFinite(parsed) ? parsed * 1000 : Number.NEGATIVE_INFINITY;
	}
	const [, wholeSeconds, fraction = "", zone = "Z"] = match;
	const parsed = Date.parse(`${wholeSeconds}${zone}`);
	if (!Number.isFinite(parsed)) return Number.NEGATIVE_INFINITY;
	return parsed * 1000 + Number(fraction.padEnd(6, "0").slice(0, 6));
};

const compareRowPosition = (
	left: { readonly createdAt: string; readonly id: string },
	right: { readonly createdAt: string; readonly id: string },
): number => {
	const byTime =
		timestampToMicros(left.createdAt) - timestampToMicros(right.createdAt);
	if (byTime !== 0 && !Number.isNaN(byTime)) return byTime < 0 ? -1 : 1;
	if (left.id === right.id) return 0;
	return left.id < right.id ? -1 : 1;
};

const compareUpdatedCursor = (
	left: { readonly updatedAt: string; readonly messageId: string },
	right: { readonly updatedAt: string; readonly messageId: string },
): number =>
	compareRowPosition(
		{ createdAt: left.updatedAt, id: left.messageId },
		{ createdAt: right.updatedAt, id: right.messageId },
	);

const oldestCachedRow = (
	records: readonly InboxCacheMessageRecord[],
): { readonly createdAt: string; readonly id: string } | null => {
	let oldest: { createdAt: string; id: string } | null = null;
	for (const record of records) {
		const position = { createdAt: record.createdAt, id: record.messageId };
		if (!oldest || compareRowPosition(position, oldest) < 0) oldest = position;
	}
	return oldest;
};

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

// Makes the newest `limit` rows of the conversation the cached window. When
// older rows exist on the server, cached rows older than this page are
// dropped: they may not connect to it (a jump in time), and the
// status-reconcile cursor taken from this page does not cover them. The
// page's newest updated_at becomes that cursor, since every row in the
// window is current as of this read.
const loadHeadWindow = async (
	ctx: PassContext,
): Promise<SyncConversationMessagesResult> => {
	const payload = await fetchMessagesPage(
		buildSyncUrl(ctx.conversationId, { kind: "none" }, ctx.limit),
		ctx.fetchImpl,
	);
	if ("error" in payload) {
		return { newMessages: [], cacheWriteMs: 0, status: "network-error" };
	}
	const messages = payload.messages ?? [];
	const scope = {
		workspaceId: ctx.workspaceId,
		cacheOwnerId: ctx.cacheOwnerId,
		conversationId: ctx.conversationId,
	};

	let newestCached: { createdAt: string; id: string } | null = null;
	try {
		const latest = await getLatestMessageWatermark({
			store: ctx.store,
			...scope,
		});
		newestCached = latest
			? { createdAt: latest.createdAt, id: latest.messageId }
			: null;
	} catch {
		newestCached = null;
	}

	const writeStart = nowMs();
	let droppedBefore: string | undefined;
	try {
		const headStart = messages[0];
		if (newestCached && headStart && payload.pageInfo?.hasMoreBefore === true) {
			const cached = await ctx.store.getConversationMessages(scope);
			const older = cached.filter(
				(record) =>
					compareRowPosition(
						{ createdAt: record.createdAt, id: record.messageId },
						headStart,
					) < 0,
			);
			if (older.length > 0) {
				await ctx.store.deleteMessages(older.map((record) => record.key));
				droppedBefore = headStart.createdAt;
			}
		}
		if (messages.length > 0) {
			await upsertMessages({
				store: ctx.store,
				...scope,
				messages: messages as unknown as readonly Record<string, unknown>[],
			});
		}
		const latestUpdated = payload.pageInfo?.latestUpdatedWatermark ?? null;
		if (latestUpdated) {
			// Never move the cursor back. A stored cursor is from an earlier
			// read, and every row this read returned is written above, so the
			// later of the two is safe; going back would re-read the same pages
			// on every pass when the rows past it are outside the window.
			const stored = await getLatestUpdatedWatermark({
				store: ctx.store,
				...scope,
			});
			const fromPage = {
				updatedAt: latestUpdated.updatedAt,
				messageId: latestUpdated.id,
			};
			if (!stored || compareUpdatedCursor(fromPage, stored) > 0) {
				await setLatestUpdatedWatermark({
					store: ctx.store,
					...scope,
					watermark: fromPage,
				});
			}
		}
	} catch {
		// Defensive: a Dexie quota or schema-bump error must not propagate
		// into the React selection effect. The next sync attempt retries.
		return {
			newMessages: messages,
			cacheWriteMs: nowMs() - writeStart,
			status: "network-error",
		};
	}

	if (messages.length === 0) {
		return {
			newMessages: [],
			cacheWriteMs: 0,
			status: newestCached ? "not-modified" : "no-watermark",
		};
	}
	return {
		newMessages: messages,
		cacheWriteMs: nowMs() - writeStart,
		status: "ok",
		...(droppedBefore ? { droppedBefore } : {}),
	};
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
			// Treat read errors as a cache miss: load the latest window.
			watermark = null;
		}
	}

	if (!watermark) {
		return loadHeadWindow(ctx);
	}

	// Page forward from the newest cached row: each page connects to the
	// rows before it, so the cached thread stays one run. Past MAX_SYNC_PAGES
	// reload the latest window instead.
	let cursor = watermark;
	const collected: Message[] = [];
	let cacheWriteMs = 0;
	for (let page = 1; ; page += 1) {
		const payload = await fetchMessagesPage(
			buildSyncUrl(
				ctx.conversationId,
				{ kind: "delta", after: cursor },
				ctx.limit,
			),
			ctx.fetchImpl,
		);
		if ("error" in payload) {
			// 4xx/5xx and JSON failures are swallowed: the React state still
			// has the network-served conversation envelope from
			// refreshConversations, and the next sync attempt will retry.
			return { newMessages: collected, cacheWriteMs, status: "network-error" };
		}
		const hasMoreAfter = payload.pageInfo?.hasMoreAfter === true;
		if (hasMoreAfter && page >= MAX_SYNC_PAGES) {
			const head = await loadHeadWindow(ctx);
			if (head.status === "network-error") {
				return { ...head, newMessages: [...collected, ...head.newMessages] };
			}
			return combineResults(
				{ newMessages: collected, cacheWriteMs, status: "ok" },
				head,
			);
		}

		const messages = payload.messages ?? [];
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
			} catch {
				// Defensive: a Dexie quota or schema-bump error must not
				// propagate into the React selection effect. The next sync
				// attempt retries.
				return {
					newMessages: [...collected, ...messages],
					cacheWriteMs: cacheWriteMs + (nowMs() - writeStart),
					status: "network-error",
				};
			}
			cacheWriteMs += nowMs() - writeStart;
			collected.push(...messages);
			const last = messages[messages.length - 1];
			if (last) cursor = { createdAt: last.createdAt, id: last.id };
		}
		if (!hasMoreAfter || messages.length === 0) break;
	}

	if (collected.length === 0) {
		return { newMessages: [], cacheWriteMs: 0, status: "not-modified" };
	}
	return { newMessages: collected, cacheWriteMs, status: "ok" };
};

const runStatusReconcilePass = async (
	ctx: PassContext,
): Promise<SyncConversationMessagesResult> => {
	const scope = {
		workspaceId: ctx.workspaceId,
		cacheOwnerId: ctx.cacheOwnerId,
		conversationId: ctx.conversationId,
	};
	let updatedCursor: { updatedAt: string; id: string } | null = null;
	try {
		const persisted = await getLatestUpdatedWatermark({
			store: ctx.store,
			...scope,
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
	let cached: InboxCacheMessageRecord[] = [];
	try {
		cached = await ctx.store.getConversationMessages(scope);
	} catch {
		cached = [];
	}

	if (!updatedCursor || cached.length === 0) {
		// No cursor taken from a server read for this cache, or nothing
		// cached. The cursor used to be guessed from the newest created_at,
		// which skipped any row updated before that time but not cached: an
		// inbound message the worker stored late, under its earlier WhatsApp
		// timestamp. Reload the latest window and take its cursor instead.
		return loadHeadWindow(ctx);
	}

	// Rows older than the cached window are not shown in this thread. Writing
	// one (a late read receipt, a backfill, a GDPR erase on an old message)
	// would make it render alone above the window, with a jump in time below
	// it. A cache smaller than one page came from a head page that held the
	// whole conversation, so it has no lower bound.
	const lowerBound = cached.length < ctx.limit ? null : oldestCachedRow(cached);

	let cursor = updatedCursor;
	const collected: Message[] = [];
	let cacheWriteMs = 0;
	for (let page = 1; ; page += 1) {
		const payload = await fetchMessagesPage(
			buildSyncUrl(
				ctx.conversationId,
				{ kind: "status", updatedAfter: cursor },
				ctx.limit,
			),
			ctx.fetchImpl,
		);
		if ("error" in payload) {
			// Status-reconcile failures are *defensively* swallowed: the
			// delta pass may have already succeeded for this call and the
			// React state is still backed by refreshConversations.
			return { newMessages: collected, cacheWriteMs, status: "network-error" };
		}

		const messages = payload.messages ?? [];
		const inWindow = lowerBound
			? messages.filter(
					(message) =>
						timestampToMicros(message.createdAt) >=
						timestampToMicros(lowerBound.createdAt),
				)
			: messages;
		if (inWindow.length > 0) {
			const writeStart = nowMs();
			try {
				await upsertMessages({
					store: ctx.store,
					...scope,
					messages: inWindow as unknown as readonly Record<string, unknown>[],
				});
			} catch {
				return {
					newMessages: [...collected, ...inWindow],
					cacheWriteMs: cacheWriteMs + (nowMs() - writeStart),
					status: "network-error",
				};
			}
			cacheWriteMs += nowMs() - writeStart;
			collected.push(...inWindow);
		}

		const latestUpdated = payload.pageInfo?.latestUpdatedWatermark ?? null;
		if (latestUpdated) {
			try {
				await setLatestUpdatedWatermark({
					store: ctx.store,
					...scope,
					watermark: {
						updatedAt: latestUpdated.updatedAt,
						messageId: latestUpdated.id,
					},
				});
			} catch {
				// Persisting the watermark is best-effort; the next pass
				// re-reads from the previous watermark.
			}
			cursor = { updatedAt: latestUpdated.updatedAt, id: latestUpdated.id };
		}

		if (payload.pageInfo?.hasMoreAfter !== true || !latestUpdated) break;
		if (page >= MAX_SYNC_PAGES) {
			const head = await loadHeadWindow(ctx);
			return combineResults(
				{ newMessages: collected, cacheWriteMs, status: "ok" },
				head,
			);
		}
	}

	if (collected.length === 0) {
		return { newMessages: [], cacheWriteMs: 0, status: "not-modified" };
	}
	return { newMessages: collected, cacheWriteMs, status: "ok" };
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
	const droppedBefore = b.droppedBefore ?? a.droppedBefore;
	return {
		newMessages: Array.from(byId.values()),
		cacheWriteMs: a.cacheWriteMs + b.cacheWriteMs,
		status: pickStatus(a.status, b.status),
		...(droppedBefore ? { droppedBefore } : {}),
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

	return runExclusive(store, conversationKeyOf(ctx), async () => {
		if (mode === "delta") {
			return runDeltaPass(ctx, input.since ?? null);
		}
		if (mode === "status-reconcile") {
			return runStatusReconcilePass(ctx);
		}

		const delta = await runDeltaPass(ctx, input.since ?? null);
		const reconcile = await runStatusReconcilePass(ctx);
		return combineResults(delta, reconcile);
	});
};

// Passes on one conversation run one at a time (selection delta, the
// detached reconcile, focus reconcile, retries, the realtime bridge). A
// reconcile reads the cached window before it writes; a latest-window reload
// running alongside could delete that window first, and the reconcile would
// then save a lone old row above a gap.
const syncQueues = new WeakMap<InboxCacheStore, Map<string, Promise<void>>>();

const conversationKeyOf = (ctx: PassContext) =>
	[ctx.workspaceId, ctx.cacheOwnerId, ctx.conversationId].join("\u001f");

const runExclusive = async <T>(
	store: InboxCacheStore,
	key: string,
	task: () => Promise<T>,
): Promise<T> => {
	let queues = syncQueues.get(store);
	if (!queues) {
		queues = new Map();
		syncQueues.set(store, queues);
	}
	const previous = queues.get(key) ?? Promise.resolve();
	let release = () => {};
	const done = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = previous.then(() => done);
	queues.set(key, tail);

	let capTimer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		previous,
		new Promise<void>((resolve) => {
			capTimer = setTimeout(resolve, SYNC_QUEUE_WAIT_CAP_MS);
		}),
	]);
	clearTimeout(capTimer);
	try {
		return await task();
	} finally {
		release();
		if (queues.get(key) === tail) queues.delete(key);
	}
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
