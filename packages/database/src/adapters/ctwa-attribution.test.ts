import { describe, expect, it } from "vitest";
import {
	getCtwaAttributionBySource,
	mapCtwaAttributionMessages,
} from "./ctwa-attribution";

// BORD-847: recording mock to assert the channel_id / date-window filters.
type RecordedCall = { method: string; args: unknown[] };
const recordingAdmin = (
	result: { data: unknown; error: { message: string } | null },
): { admin: unknown; calls: RecordedCall[] } => {
	const calls: RecordedCall[] = [];
	const thenable: PromiseLike<typeof result> & Record<string, unknown> = {
		// biome-ignore lint/suspicious/noThenProperty: intentional thenable mock of Supabase query builder
		then: (onfulfilled?: (value: typeof result) => unknown) =>
			Promise.resolve(onfulfilled ? onfulfilled(result) : result),
	};
	const proxy: Record<string, unknown> = new Proxy(thenable, {
		get(target, prop) {
			if (prop === "then") return target.then;
			return (...args: unknown[]) => {
				calls.push({ method: String(prop), args });
				return proxy;
			};
		},
	});
	return { admin: { from: () => proxy }, calls };
};

describe("mapCtwaAttributionMessages", () => {
	it("groups CTWA referrals by source and counts conversations, contacts, and replies", () => {
		const rows = [
			{
				id: "m1",
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				contact_id: "contact-1",
				direction: "inbound",
				created_at: "2026-05-11T10:00:00.000Z",
				payload: {
					ctwaReferral: {
						sourceType: "ad",
						sourceId: "source-1",
						sourceUrl: "https://fb.me/source",
						mediaType: "image",
						utm: { source: "meta" },
					},
				},
			},
			{
				id: "m2",
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				contact_id: "contact-1",
				direction: "outbound",
				created_at: "2026-05-11T10:05:00.000Z",
				payload: {},
			},
			{
				id: "m3",
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				contact_id: "contact-1",
				direction: "inbound",
				created_at: "2026-05-11T10:10:00.000Z",
				payload: {},
			},
			{
				id: "m4",
				workspace_id: "ws-1",
				conversation_id: "conv-2",
				contact_id: "contact-2",
				direction: "inbound",
				created_at: "2026-05-11T11:00:00.000Z",
				payload: {
					ctwaReferral: {
						sourceType: "ad",
						sourceId: "source-1",
						utm: {},
					},
				},
			},
		];

		const result = mapCtwaAttributionMessages(rows);

		expect(result).toEqual([
			expect.objectContaining({
				sourceId: "source-1",
				sourceType: "ad",
				inboundMessages: 2,
				conversations: 2,
				contacts: 2,
				operatorReplies: 1,
				followUpReplies: 1,
				firstSeenAt: "2026-05-11T10:00:00.000Z",
				lastSeenAt: "2026-05-11T11:00:00.000Z",
			}),
		]);
	});
});

describe("getCtwaAttributionBySource (BORD-847)", () => {
	it("applies channel_id + date-window filters when opts provided", async () => {
		const { admin, calls } = recordingAdmin({ data: [], error: null });
		await getCtwaAttributionBySource(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
			30,
			{
				channelId: "chan-9",
				fromIso: "2026-06-01T00:00:00.000Z",
				toIso: "2026-06-08T00:00:00.000Z",
			},
		);
		expect(
			calls.some(
				(c) =>
					c.method === "eq" &&
					c.args[0] === "channel_id" &&
					c.args[1] === "chan-9",
			),
		).toBe(true);
		expect(
			calls.some(
				(c) =>
					c.method === "gte" &&
					c.args[0] === "created_at" &&
					c.args[1] === "2026-06-01T00:00:00.000Z",
			),
		).toBe(true);
		expect(
			calls.some(
				(c) =>
					c.method === "lte" &&
					c.args[0] === "created_at" &&
					c.args[1] === "2026-06-08T00:00:00.000Z",
			),
		).toBe(true);
	});

	it("does NOT add a channel_id filter when channelId is omitted", async () => {
		const { admin, calls } = recordingAdmin({ data: [], error: null });
		// biome-ignore lint/suspicious/noExplicitAny: test double
		await getCtwaAttributionBySource(admin as any, "ws-1", 30);
		expect(
			calls.some((c) => c.method === "eq" && c.args[0] === "channel_id"),
		).toBe(false);
	});
});
