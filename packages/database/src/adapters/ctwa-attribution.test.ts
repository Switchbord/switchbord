import { describe, expect, it } from "vitest";
import { mapCtwaAttributionMessages } from "./ctwa-attribution";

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
