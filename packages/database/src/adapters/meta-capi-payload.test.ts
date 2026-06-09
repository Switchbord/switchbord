import { describe, expect, it } from "vitest";
import { buildBusinessMessagingCapiPayload } from "./meta-capi-payload";

describe("buildBusinessMessagingCapiPayload", () => {
	it("builds a Business Messaging CAPI Purchase payload with CTWA click id", () => {
		const payload = buildBusinessMessagingCapiPayload({
			eventName: "Purchase",
			eventTime: "2026-06-09T10:00:00.000Z",
			eventId: "meta-capi:purchase:w1:r123:2026-06-09T10:00:00.000Z",
			userData: {
				page_id: "810449102484598",
				ctwa_clid: "ARAk-test",
				ph: "hash",
			},
			customData: { currency: "EUR", value: 1234.56 },
		});

		expect(payload).toEqual({
			data: [
				{
					event_name: "Purchase",
					event_time: 1780999200,
					event_id: "meta-capi:purchase:w1:r123:2026-06-09T10:00:00.000Z",
					action_source: "business_messaging",
					messaging_channel: "whatsapp",
					user_data: {
						page_id: "810449102484598",
						ctwa_clid: "ARAk-test",
						ph: "hash",
					},
					custom_data: { currency: "EUR", value: 1234.56 },
				},
			],
			partner_agent: "switchbord",
		});
	});

	it("includes test_event_code only when configured", () => {
		expect(
			buildBusinessMessagingCapiPayload({
				eventName: "Lead",
				eventTime: "2026-06-09T10:00:00.000Z",
				eventId: "event-1",
				userData: {},
				customData: {},
				testEventCode: "TEST123",
			}),
		).toHaveProperty("test_event_code", "TEST123");

		expect(
			buildBusinessMessagingCapiPayload({
				eventName: "Lead",
				eventTime: "2026-06-09T10:00:00.000Z",
				eventId: "event-1",
				userData: {},
				customData: {},
			}),
		).not.toHaveProperty("test_event_code");
	});

	it("drops empty user_data values recursively", () => {
		const payload = buildBusinessMessagingCapiPayload({
			eventName: "Lead",
			eventTime: "2026-06-09T10:00:00.000Z",
			eventId: "event-1",
			userData: {
				ctwa_clid: " ",
				page_id: null,
				external_id: "hash",
				nested: { keep: "yes", drop: "" },
			},
			customData: {},
		});

		expect(payload.data[0]?.user_data).toEqual({
			external_id: "hash",
			nested: { keep: "yes" },
		});
		expect(JSON.stringify(payload)).not.toContain("access_token");
	});
});
