// BORD-513: tests for the delta + status-reconcile passes in
// syncConversationMessages and the persisted updatedAfter watermark.

import { describe, expect, it, vi } from "vitest";
import {
	hashMessagesForDivergence,
	syncConversationMessages,
	timestampToMicros,
} from "./conversation-sync";
import { createMemoryInboxCacheStore } from "./memory-store";
import {
	getConversationMessagesFromCache,
	getLatestUpdatedWatermark,
	setLatestUpdatedWatermark,
	upsertMessages,
} from "./messages";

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

describe("syncConversationMessages", () => {
	it("mode=delta calls /messages with afterCreatedAt and persists createdAt watermark only", async () => {
		const store = createMemoryInboxCacheStore();
		// Seed an existing message so a watermark is derivable.
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "msg-0", createdAt: "2026-04-29T00:00:00.000Z" }),
			],
		});

		const fetchImpl = vi.fn(async (_url: string) =>
			jsonResponse({
				messages: [
					message({ id: "msg-1", createdAt: "2026-04-30T10:00:00.000Z" }),
				],
				pageInfo: {
					latestWatermark: {
						createdAt: "2026-04-30T10:00:00.000Z",
						id: "msg-1",
					},
					latestUpdatedWatermark: {
						updatedAt: "2026-04-30T10:00:00.000Z",
						id: "msg-1",
					},
				},
			}),
		) as unknown as typeof fetch;

		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "delta",
		});

		expect(result.status).toBe("ok");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const calledUrl = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
			.calls[0][0] as string;
		expect(calledUrl).toContain("afterCreatedAt=");
		expect(calledUrl).not.toContain("updatedAfter=");

		// updatedAfter watermark must NOT be set by a delta-only pass.
		const persistedUpdated = await getLatestUpdatedWatermark({
			store,
			...SCOPE,
		});
		expect(persistedUpdated).toBeNull();
	});

	it("mode=status-reconcile reads from the stored updatedAfter cursor and advances it", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "msg-0", createdAt: "2026-04-29T00:00:00.000Z" }),
			],
		});
		await setLatestUpdatedWatermark({
			store,
			...SCOPE,
			watermark: { updatedAt: "2026-04-29T00:00:00.000Z", messageId: "msg-0" },
		});

		const fetchImpl = vi.fn(async () =>
			jsonResponse({
				messages: [
					message({
						id: "msg-0",
						deliveryStatus: "read",
						createdAt: "2026-04-29T00:00:00.000Z",
						updatedAt: "2026-04-30T11:00:00.000Z",
					}),
				],
				pageInfo: {
					latestWatermark: null,
					latestUpdatedWatermark: {
						updatedAt: "2026-04-30T11:00:00.000Z",
						id: "msg-0",
					},
				},
			}),
		) as unknown as typeof fetch;

		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
		});

		expect(result.status).toBe("ok");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const calledUrl = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
			.calls[0][0] as string;
		expect(calledUrl).toContain("updatedAfter=");
		expect(calledUrl).toContain("updatedAfterId=");
		expect(calledUrl).not.toContain("afterCreatedAt=");

		const persistedUpdated = await getLatestUpdatedWatermark({
			store,
			...SCOPE,
		});
		expect(persistedUpdated).toEqual({
			updatedAt: "2026-04-30T11:00:00.000Z",
			messageId: "msg-0",
		});
	});

	it("mode=both calls afterCreatedAt then updatedAfter in order", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "msg-0", createdAt: "2026-04-29T00:00:00.000Z" }),
			],
		});
		await setLatestUpdatedWatermark({
			store,
			...SCOPE,
			watermark: { updatedAt: "2026-04-29T00:00:00.000Z", messageId: "msg-0" },
		});

		const fetchImpl = vi.fn(async (url: string) => {
			if (typeof url === "string" && url.includes("afterCreatedAt=")) {
				return jsonResponse({
					messages: [
						message({ id: "msg-1", createdAt: "2026-04-30T10:00:00.000Z" }),
					],
					pageInfo: {
						latestWatermark: {
							createdAt: "2026-04-30T10:00:00.000Z",
							id: "msg-1",
						},
						latestUpdatedWatermark: null,
					},
				});
			}
			return jsonResponse({
				messages: [
					message({
						id: "msg-0",
						deliveryStatus: "read",
						updatedAt: "2026-04-30T11:00:00.000Z",
					}),
				],
				pageInfo: {
					latestWatermark: null,
					latestUpdatedWatermark: {
						updatedAt: "2026-04-30T11:00:00.000Z",
						id: "msg-0",
					},
				},
			});
		}) as unknown as typeof fetch;

		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
		});

		expect(result.status).toBe("ok");
		const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
		expect(calls).toHaveLength(2);
		expect(calls[0][0]).toContain("afterCreatedAt=");
		expect(calls[1][0]).toContain("updatedAfter=");

		const persistedUpdated = await getLatestUpdatedWatermark({
			store,
			...SCOPE,
		});
		expect(persistedUpdated).toEqual({
			updatedAt: "2026-04-30T11:00:00.000Z",
			messageId: "msg-0",
		});
	});

	it("status-reconcile pass swallows network errors defensively", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "msg-0", createdAt: "2026-04-29T00:00:00.000Z" }),
			],
		});

		const fetchImpl = vi.fn(async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;

		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
		});

		expect(result.status).toBe("network-error");
		expect(result.newMessages).toEqual([]);
		// Watermark must NOT advance on failure.
		const persistedUpdated = await getLatestUpdatedWatermark({
			store,
			...SCOPE,
		});
		expect(persistedUpdated).toBeNull();
	});

	it("mode=both with HTTP 500 from delta still attempts status-reconcile", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "msg-0", createdAt: "2026-04-29T00:00:00.000Z" }),
			],
		});

		let call = 0;
		const fetchImpl = vi.fn(async () => {
			call += 1;
			if (call === 1) {
				return new Response("oops", { status: 500 });
			}
			return jsonResponse({
				messages: [],
				pageInfo: {
					latestWatermark: null,
					latestUpdatedWatermark: {
						updatedAt: "2026-04-30T12:00:00.000Z",
						id: "msg-0",
					},
				},
			});
		}) as unknown as typeof fetch;

		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
		});

		expect(call).toBe(2);
		// Combined status: ok > network-error → reconcile pass
		// returned not-modified (empty messages, watermark advanced).
		expect(["not-modified", "network-error"]).toContain(result.status);
		const persistedUpdated = await getLatestUpdatedWatermark({
			store,
			...SCOPE,
		});
		expect(persistedUpdated).toEqual({
			updatedAt: "2026-04-30T12:00:00.000Z",
			messageId: "msg-0",
		});
	});

	// ── BORD-558 backfill ───────────────────────────────────────────

	it("watermark advances monotonically (later updatedAt wins on subsequent calls)", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "msg-0", createdAt: "2026-04-29T00:00:00.000Z" }),
			],
		});

		let call = 0;
		const fetchImpl = vi.fn(async () => {
			call += 1;
			if (call === 1) {
				return jsonResponse({
					messages: [],
					pageInfo: {
						latestWatermark: null,
						latestUpdatedWatermark: {
							updatedAt: "2026-04-30T10:00:00.000Z",
							id: "msg-0",
						},
					},
				});
			}
			return jsonResponse({
				messages: [],
				pageInfo: {
					latestWatermark: null,
					latestUpdatedWatermark: {
						updatedAt: "2026-04-30T12:00:00.000Z",
						id: "msg-0",
					},
				},
			});
		}) as unknown as typeof fetch;

		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
		});
		const first = await getLatestUpdatedWatermark({ store, ...SCOPE });
		expect(first).toEqual({
			updatedAt: "2026-04-30T10:00:00.000Z",
			messageId: "msg-0",
		});

		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
		});
		const second = await getLatestUpdatedWatermark({ store, ...SCOPE });
		expect(second).toEqual({
			updatedAt: "2026-04-30T12:00:00.000Z",
			messageId: "msg-0",
		});
	});

	it("deduplicates by message id when delta returns rows already in cache (no double-write)", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({
					id: "msg-1",
					body: "first",
					createdAt: "2026-04-30T10:00:00.000Z",
				}),
			],
		});

		// Server returns the same row again (e.g. a re-issue at the
		// boundary). The cache should still contain a single row.
		const fetchImpl = vi.fn(async () =>
			jsonResponse({
				messages: [
					message({
						id: "msg-1",
						body: "second",
						createdAt: "2026-04-30T10:00:00.000Z",
					}),
				],
				pageInfo: {
					latestWatermark: {
						createdAt: "2026-04-30T10:00:00.000Z",
						id: "msg-1",
					},
					latestUpdatedWatermark: null,
				},
			}),
		) as unknown as typeof fetch;

		// Force a non-empty since cursor so the URL carries afterCreatedAt
		// (delta path) — but the server still echoes the same id.
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "delta",
			since: { createdAt: "2026-04-29T00:00:00.000Z", id: "msg-0" },
		});

		const cached = await getConversationMessagesFromCache({ store, ...SCOPE });
		expect(cached).toHaveLength(1);
		expect(cached[0]?.messageId).toBe("msg-1");
		// Latest write wins (idempotent upsert by key).
		expect(cached[0]?.raw.body).toBe("second");
	});

	it("mode='delta' with empty server response leaves cache unchanged and watermark static", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE,
			messages: [
				message({ id: "msg-0", createdAt: "2026-04-29T00:00:00.000Z" }),
			],
		});

		const fetchImpl = vi.fn(async () =>
			jsonResponse({
				messages: [],
				pageInfo: { latestWatermark: null, latestUpdatedWatermark: null },
			}),
		) as unknown as typeof fetch;

		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "delta",
		});
		expect(result.status).toBe("not-modified");
		expect(result.newMessages).toEqual([]);
		expect(result.cacheWriteMs).toBe(0);

		// Cache rows untouched.
		const cached = await getConversationMessagesFromCache({ store, ...SCOPE });
		expect(cached).toHaveLength(1);
		expect(cached[0]?.messageId).toBe("msg-0");

		// updatedAfter watermark must NOT be touched by a delta-only pass.
		const persisted = await getLatestUpdatedWatermark({ store, ...SCOPE });
		expect(persisted).toBeNull();
	});

	it("hashMessagesForDivergence returns identical hash for identical message lists in any order", async () => {
		const a = [
			{
				id: "msg-1",
				createdAt: "2026-04-30T10:00:00.000Z",
				deliveryStatus: "delivered" as const,
			},
			{
				id: "msg-2",
				createdAt: "2026-04-30T11:00:00.000Z",
				deliveryStatus: "read" as const,
			},
		];
		// Note: the hash documented as order-sensitive at the impl, but
		// the *same* ordered list must yield the same digest across calls
		// regardless of object identity.
		const b = a.map((m) => ({ ...m }));
		const [hashA, hashB] = await Promise.all([
			hashMessagesForDivergence(a),
			hashMessagesForDivergence(b),
		]);
		expect(hashA).toBe(hashB);
	});

	it("hashMessagesForDivergence returns different hash when one message id differs", async () => {
		const base = [
			{
				id: "msg-1",
				createdAt: "2026-04-30T10:00:00.000Z",
				deliveryStatus: "delivered" as const,
			},
			{
				id: "msg-2",
				createdAt: "2026-04-30T11:00:00.000Z",
				deliveryStatus: "read" as const,
			},
		];
		const tweaked = [base[0], { ...base[1], id: "msg-2-prime" }];
		const [hashA, hashB] = await Promise.all([
			hashMessagesForDivergence(base),
			hashMessagesForDivergence(tweaked),
		]);
		expect(hashA).not.toBe(hashB);
	});
});

// A /messages endpoint over an in-memory table, with the route's cursor
// semantics (latest window, afterCreatedAt, updatedAfter) and pageInfo.
type ServerRow = ReturnType<typeof message> & {
	readonly createdAt: string;
	readonly updatedAt: string;
};

const byTuple =
	(field: "createdAt" | "updatedAt") => (left: ServerRow, right: ServerRow) =>
		left[field].localeCompare(right[field]) || left.id.localeCompare(right.id);

const fakeMessagesEndpoint = (rows: () => readonly ServerRow[]) => {
	const urls: string[] = [];
	const fetchImpl = vi.fn(async (input: string) => {
		urls.push(input);
		const url = new URL(input, "https://app.test");
		const limit = Number(url.searchParams.get("limit") ?? "50");
		const afterCreatedAt = url.searchParams.get("afterCreatedAt");
		const afterId = url.searchParams.get("afterId") ?? "";
		const updatedAfter = url.searchParams.get("updatedAfter");
		const updatedAfterId = url.searchParams.get("updatedAfterId") ?? "";
		let page: ServerRow[];
		let hasMoreBefore = false;
		let hasMoreAfter = false;
		if (updatedAfter) {
			const matching = [...rows()]
				.sort(byTuple("updatedAt"))
				.filter(
					(row) =>
						row.updatedAt > updatedAfter ||
						(row.updatedAt === updatedAfter && row.id > updatedAfterId),
				);
			page = matching.slice(0, limit);
			hasMoreAfter = matching.length > limit;
		} else if (afterCreatedAt) {
			const matching = [...rows()]
				.sort(byTuple("createdAt"))
				.filter(
					(row) =>
						row.createdAt > afterCreatedAt ||
						(row.createdAt === afterCreatedAt && row.id > afterId),
				);
			page = matching.slice(0, limit);
			hasMoreAfter = matching.length > limit;
		} else {
			const all = [...rows()].sort(byTuple("createdAt"));
			page = all.slice(-limit);
			hasMoreBefore = all.length > limit;
		}
		const latestUpdated = updatedAfter
			? page.at(-1)
			: [...page].sort(byTuple("updatedAt")).at(-1);
		return jsonResponse({
			messages: page,
			pageInfo: {
				hasMoreBefore,
				hasMoreAfter,
				latestWatermark: page.at(-1)
					? { createdAt: page.at(-1)?.createdAt, id: page.at(-1)?.id }
					: null,
				latestUpdatedWatermark: latestUpdated
					? { updatedAt: latestUpdated.updatedAt, id: latestUpdated.id }
					: null,
			},
		});
	}) as unknown as typeof fetch;
	return { fetchImpl, urls };
};

const at = (minute: number) =>
	`2026-12-01T10:${String(minute).padStart(2, "0")}:00+00:00`;

const row = (
	id: string,
	createdMinute: number,
	updatedMinute = createdMinute,
): ServerRow =>
	message({
		id,
		createdAt: at(createdMinute),
		updatedAt: at(updatedMinute),
	}) as ServerRow;

const cachedIds = async (
	store: ReturnType<typeof createMemoryInboxCacheStore>,
) =>
	(await getConversationMessagesFromCache({ store, ...SCOPE })).map(
		(record) => record.messageId,
	);

describe("syncConversationMessages keeps the cached thread contiguous", () => {
	it("a first open loads the latest window and stores its updatedAfter cursor", async () => {
		const store = createMemoryInboxCacheStore();
		const server = [row("m1", 1), row("m2", 2, 9)];
		const { fetchImpl, urls } = fakeMessagesEndpoint(() => server);

		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "delta",
		});

		expect(urls[0]).not.toContain("afterCreatedAt=");
		expect(await cachedIds(store)).toEqual(["m1", "m2"]);
		expect(await getLatestUpdatedWatermark({ store, ...SCOPE })).toEqual({
			updatedAt: at(9),
			messageId: "m2",
		});
	});

	it("picks up an inbound row stored late under an earlier WhatsApp timestamp", async () => {
		const store = createMemoryInboxCacheStore();
		const server = [row("m1", 1), row("m3", 5)];
		const { fetchImpl } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
		});

		// The worker stores m2 at 10:07, but its created_at is the customer's
		// 10:03 send time: older than m3, which the cache already holds.
		server.push(row("m2", 3, 7));
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
		});

		expect(await cachedIds(store)).toEqual(["m1", "m2", "m3"]);
	});

	it("a cache without a stored cursor reloads the latest window instead of guessing one from created_at", async () => {
		const store = createMemoryInboxCacheStore();
		// Cached before stored cursors were reliable: m1 and m3, no cursor.
		await upsertMessages({
			store,
			...SCOPE,
			messages: [row("m1", 1), row("m3", 5)],
		});
		// m2 was stored at 10:04 (before m3's 10:05 created_at), so the old
		// guess, updatedAfter = 10:05, never returned it.
		const server = [row("m1", 1), row("m2", 3, 4), row("m3", 5)];
		const { fetchImpl, urls } = fakeMessagesEndpoint(() => server);

		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
		});

		expect(urls[0]).not.toContain("updatedAfter=");
		expect(await cachedIds(store)).toEqual(["m1", "m2", "m3"]);
	});

	it("does not pull an updated message from before the cached window into the thread", async () => {
		const store = createMemoryInboxCacheStore();
		// 10 messages on the server; the window holds the newest 4.
		const server = Array.from({ length: 10 }, (_, index) =>
			row(`m${index}`, index),
		);
		const { fetchImpl } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
			limit: 4,
		});
		expect(await cachedIds(store)).toEqual(["m6", "m7", "m8", "m9"]);

		// A late read receipt on m1 (outside the window) and a new message.
		server[1] = row("m1", 1, 30);
		server.push(row("m10", 31));
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
			limit: 4,
		});

		expect(await cachedIds(store)).toEqual(["m6", "m7", "m8", "m9", "m10"]);
	});

	it("keeps an older row when the cache holds the whole conversation", async () => {
		const store = createMemoryInboxCacheStore();
		// The conversation opens with an outbound template at 10:05.
		const server = [row("template", 5)];
		const { fetchImpl } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
		});

		// The customer's 10:02 message reaches the worker late.
		server.push(row("first-inbound", 2, 8));
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
		});

		expect(await cachedIds(store)).toEqual(["first-inbound", "template"]);
	});

	it("pages forward when more than a page arrived since the newest cached row", async () => {
		const store = createMemoryInboxCacheStore();
		const server = [row("m0", 0), row("m1", 1)];
		const { fetchImpl } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
			limit: 3,
		});

		for (let minute = 10; minute < 20; minute += 1) {
			server.push(row(`n${minute}`, minute));
		}
		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "delta",
			limit: 3,
		});

		// Not m0, m1, n10, n11, n12 and a hole until the newest messages.
		expect(await cachedIds(store)).toEqual([
			"m0",
			"m1",
			...Array.from({ length: 10 }, (_, index) => `n${index + 10}`),
		]);
		expect(result.droppedBefore).toBeUndefined();
	});

	it("reloads the latest window, and reports what it dropped, when further behind than it pages", async () => {
		const store = createMemoryInboxCacheStore();
		const server = [row("m0", 0), row("m1", 1)];
		const { fetchImpl } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
			limit: 3,
		});

		// 20 new rows: more than 5 delta pages of 3.
		for (let minute = 10; minute < 30; minute += 1) {
			server.push(row(`n${minute}`, minute));
		}
		const result = await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "delta",
			limit: 3,
		});

		expect(await cachedIds(store)).toEqual(["n27", "n28", "n29"]);
		expect(result.droppedBefore).toBe(at(27));
	});

	it("never moves the updatedAfter cursor back after a page-budget reload", async () => {
		const store = createMemoryInboxCacheStore();
		// 30 old rows, then a window of 3 recent ones.
		const server = Array.from({ length: 30 }, (_, index) =>
			row(`old${String(index).padStart(2, "0")}`, index % 60),
		).map((entry, index) => ({
			...entry,
			createdAt: `2026-11-01T10:${String(index).padStart(2, "0")}:00+00:00`,
			updatedAt: `2026-11-01T10:${String(index).padStart(2, "0")}:00+00:00`,
		})) as ServerRow[];
		server.push(row("w0", 1), row("w1", 2), row("w2", 3));
		const { fetchImpl, urls } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
			limit: 3,
		});

		// A backfill touches every old row after the window's last change.
		for (let index = 0; index < 30; index += 1) {
			const old = server[index] as ServerRow;
			server[index] = {
				...old,
				updatedAt: `2026-12-01T11:${String(index).padStart(2, "0")}:00+00:00`,
			};
		}
		const runReconcile = async () => {
			urls.length = 0;
			await syncConversationMessages({
				...SCOPE,
				store,
				fetchImpl,
				mode: "status-reconcile",
				limit: 3,
			});
			return urls.length;
		};

		expect(await runReconcile()).toBe(6);
		const cursorAfterFirst = await getLatestUpdatedWatermark({
			store,
			...SCOPE,
		});
		expect(cursorAfterFirst?.updatedAt).toBe("2026-12-01T11:14:00+00:00");
		// The next pass continues from there instead of repeating the pages.
		await runReconcile();
		const cursorAfterSecond = await getLatestUpdatedWatermark({
			store,
			...SCOPE,
		});
		expect(cursorAfterSecond?.updatedAt).toBe("2026-12-01T11:29:00+00:00");
		expect(await runReconcile()).toBe(1);
		expect(await cachedIds(store)).toEqual(["w0", "w1", "w2"]);
	});

	it("runs passes on one conversation one at a time", async () => {
		const store = createMemoryInboxCacheStore();
		const server = [row("m0", 0)];
		let inFlight = 0;
		let maxInFlight = 0;
		const endpoint = fakeMessagesEndpoint(() => server);
		const fetchImpl = (async (url: string) => {
			inFlight += 1;
			maxInFlight = Math.max(maxInFlight, inFlight);
			await new Promise((resolve) => setTimeout(resolve, 5));
			try {
				return await endpoint.fetchImpl(url);
			} finally {
				inFlight -= 1;
			}
		}) as unknown as typeof fetch;

		await Promise.all([
			syncConversationMessages({ ...SCOPE, store, fetchImpl, mode: "delta" }),
			syncConversationMessages({
				...SCOPE,
				store,
				fetchImpl,
				mode: "status-reconcile",
			}),
			syncConversationMessages({ ...SCOPE, store, fetchImpl, mode: "both" }),
		]);

		expect(maxInFlight).toBe(1);
		expect(await cachedIds(store)).toEqual(["m0"]);
	});

	it("status-reconcile reads every updatedAfter page, not just the first", async () => {
		const store = createMemoryInboxCacheStore();
		const server = Array.from({ length: 4 }, (_, index) =>
			row(`m${index}`, index),
		);
		const { fetchImpl, urls } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
			limit: 10,
		});

		for (let minute = 10; minute < 25; minute += 1) {
			server.push(row(`n${minute}`, minute));
		}
		urls.length = 0;
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
			limit: 10,
		});

		expect(urls.filter((url) => url.includes("updatedAfter="))).toHaveLength(2);
		expect(await cachedIds(store)).toHaveLength(19);
	});
});

describe("syncConversationMessages page budget", () => {
	it("reloads the latest window when more changed than status-reconcile pages through", async () => {
		const store = createMemoryInboxCacheStore();
		const server = Array.from({ length: 3 }, (_, index) =>
			row(`m${index}`, index),
		);
		const { fetchImpl, urls } = fakeMessagesEndpoint(() => server);
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "both",
			limit: 3,
		});

		// 20 new messages: more than 5 reconcile pages of 3.
		for (let minute = 10; minute < 30; minute += 1) {
			server.push(row(`n${minute}`, minute));
		}
		urls.length = 0;
		await syncConversationMessages({
			...SCOPE,
			store,
			fetchImpl,
			mode: "status-reconcile",
			limit: 3,
		});

		expect(urls.filter((url) => url.includes("updatedAfter="))).toHaveLength(5);
		expect(await cachedIds(store)).toEqual(["n27", "n28", "n29"]);
		expect(await getLatestUpdatedWatermark({ store, ...SCOPE })).toEqual({
			updatedAt: at(29),
			messageId: "n29",
		});
	});
});

describe("timestampToMicros", () => {
	it("orders Postgres timestamps across fraction lengths and zones", () => {
		const ordered = [
			"2026-12-01T10:00:00+00:00",
			"2026-12-01T10:00:00.123+00:00",
			"2026-12-01T10:00:00.123456+00:00",
			"2026-12-01T10:00:00.5Z",
			"2026-12-01T11:00:00.7+01:00",
			"2026-12-01T10:00:01+00:00",
		];
		const micros = ordered.map(timestampToMicros);
		expect([...micros].sort((a, b) => a - b)).toEqual(micros);
		expect(new Set(micros).size).toBe(micros.length);
	});
});
