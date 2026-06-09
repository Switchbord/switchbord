import { describe, expect, it } from "vitest";
import { createFakeSupabaseAdmin } from "./meta-capi-test-utils";
import { queueTravelContextCapiEventsForConversation } from "./meta-capi-travel-context-events";

describe("Meta CAPI travel context event bridge", () => {
	it("queues quote and purchase events from bounded Travio travel context", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			conversation_attributions: [
				{
					id: "attr-1",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					contact_id: "contact-1",
					conversation_id: "conv-1",
					source_type: "ad",
					ctwa_clid: "click-1",
					first_seen_at: "2026-06-09T09:00:00.000Z",
				},
			],
			channel_meta_capi_bindings: [
				{
					id: "binding-1",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					dataset_id: "dataset-1",
					page_id: "page-1",
					enabled: true,
					dry_run: true,
					allowed_event_names: ["QuoteRequested", "Purchase"],
				},
			],
			contacts: [
				{
					id: "contact-1",
					workspace_id: "ws-1",
					phone_e164: "+155****4567",
				},
			],
			meta_capi_events: [],
			outbox_jobs: [],
			whatsapp_provider_accounts: [],
		});

		await queueTravelContextCapiEventsForConversation(admin as never, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			conversationId: "conv-1",
			snapshotAt: "2026-06-09T12:00:00.000Z",
			travel: {
				version: "gb_travel_context_v1",
				history: {
					recentQuotes: [
						{
							reservationId: "quote-1",
							destination: "Sardegna",
							departureDate: "2026-07-01",
							priceGross: 1234.56,
							status: 0,
						},
					],
					lastConfirmedTrip: {
						reservationId: "res-1",
						destination: "Calabria",
						departureDate: "2026-08-01",
						priceGross: 2222.22,
						paxCount: 4,
						status: 3,
					},
				},
			},
		});

		expect(store.meta_capi_events.map((row) => row.event_name)).toEqual([
			"QuoteRequested",
			"Purchase",
		]);
		expect(store.outbox_jobs).toHaveLength(2);
	});
});
