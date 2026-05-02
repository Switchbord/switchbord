// BORD-513: tests for the delta + status-reconcile passes in
// syncConversationMessages and the persisted updatedAfter watermark.

import { describe, expect, it, vi } from "vitest";
import { syncConversationMessages } from "./conversation-sync";
import { createMemoryInboxCacheStore } from "./memory-store";
import { getLatestUpdatedWatermark, upsertMessages } from "./messages";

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

	it("mode=status-reconcile uses best-available watermark and writes latestMessageUpdatedAt", async () => {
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
});
