import { describe, expect, it } from "vitest";
import {
	findBestCtwaAttributionForContact,
	queuePurchaseCapiEvent,
	queueQuoteRequestedCapiEvent,
} from "./meta-capi-reservation-events";
import { createFakeSupabaseAdmin } from "./meta-capi-test-utils";

describe("Meta CAPI reservation events", () => {
	const baseStore = () => ({
		conversation_attributions: [
			{
				id: "attr-1",
				workspace_id: "ws-1",
				channel_id: "ch-1",
				contact_id: "contact-1",
				conversation_id: "conv-1",
				source_type: "ad",
				ctwa_clid: "click-1",
				wa_id: "+15551234567",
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
			{ id: "contact-1", workspace_id: "ws-1", phone_e164: "+15551234567" },
		],
		meta_capi_events: [],
		outbox_jobs: [],
		whatsapp_provider_accounts: [],
	});

	it("finds the earliest CTWA attribution for a contact", async () => {
		const { admin } = createFakeSupabaseAdmin(baseStore());

		await expect(
			findBestCtwaAttributionForContact(admin as never, {
				workspaceId: "ws-1",
				contactId: "contact-1",
				conversationId: "conv-1",
			}),
		).resolves.toEqual(
			expect.objectContaining({ id: "attr-1", ctwaClid: "click-1" }),
		);
	});

	it("queues QuoteRequested with deterministic id and safe custom data", async () => {
		const { admin, store } = createFakeSupabaseAdmin(baseStore());

		await queueQuoteRequestedCapiEvent(admin as never, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			conversationId: "conv-1",
			reservationTravioId: "quote-1",
			occurredAt: "2026-06-09T10:00:00.000Z",
			priceGross: 1234.56,
			destination: "Sardegna",
		});

		expect(store.meta_capi_events).toHaveLength(1);
		expect(store.meta_capi_events[0]).toMatchObject({
			event_name: "QuoteRequested",
			event_id: "meta-capi:quote:ws-1:quote-1:attr-1",
			custom_data: expect.objectContaining({
				currency: "EUR",
				value: 1234.56,
				content_name: "Sardegna",
				reservation_travio_id: "quote-1",
			}),
		});
		expect(store.outbox_jobs[0]).toMatchObject({
			job_type: "meta.capi.dispatch",
			dedupe_key: "meta.capi.dispatch:meta-capi:quote:ws-1:quote-1:attr-1",
		});
	});

	it("queues Purchase only for status 3 and de-duplicates repeated confirmations", async () => {
		const { admin, store } = createFakeSupabaseAdmin(baseStore());

		await expect(
			queuePurchaseCapiEvent(admin as never, {
				workspaceId: "ws-1",
				contactId: "contact-1",
				conversationId: "conv-1",
				reservationTravioId: "res-1",
				status: 0,
				occurredAt: "2026-06-09T10:00:00.000Z",
			}),
		).resolves.toEqual({ queued: false, reason: "reservation_not_confirmed" });

		await queuePurchaseCapiEvent(admin as never, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			conversationId: "conv-1",
			reservationTravioId: "res-1",
			reservationNumber: "R-1",
			status: 3,
			confirmationTimestamp: "2026-06-09T11:00:00.000Z",
			occurredAt: "2026-06-09T10:00:00.000Z",
			margin: 234.5,
			priceGross: 1234.56,
			destination: "Sardegna",
			paxCount: 4,
		});
		await queuePurchaseCapiEvent(admin as never, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			conversationId: "conv-1",
			reservationTravioId: "res-1",
			status: 3,
			confirmationTimestamp: "2026-06-09T11:00:00.000Z",
			occurredAt: "2026-06-09T10:00:00.000Z",
			margin: 234.5,
		});

		expect(store.meta_capi_events).toHaveLength(1);
		expect(store.meta_capi_events[0]).toMatchObject({
			event_name: "Purchase",
			event_id: "meta-capi:purchase:ws-1:res-1:2026-06-09T11:00:00.000Z",
			custom_data: expect.objectContaining({
				currency: "EUR",
				value: 234.5,
				reservation_travio_id: "res-1",
				reservation_number: "R-1",
				destination: "Sardegna",
				status: 3,
				pax_count: 4,
			}),
		});
		expect(store.outbox_jobs).toHaveLength(1);
	});
});
