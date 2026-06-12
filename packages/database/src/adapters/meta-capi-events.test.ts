import { describe, expect, it } from "vitest";
import {
	buildMetaCapiEventId,
	queueMetaCapiEventInSupabase,
} from "./meta-capi-events";
import { createFakeSupabaseAdmin } from "./meta-capi-test-utils";

describe("Meta CAPI event ledger", () => {
	it("builds deterministic event ids", () => {
		expect(
			buildMetaCapiEventId({
				eventName: "Lead",
				workspaceId: "ws-1",
				conversationId: "conv-1",
				attributionId: "attr-1",
			}),
		).toBe("meta-capi:lead:ws-1:conv-1:attr-1");
		expect(
			buildMetaCapiEventId({
				eventName: "QuoteRequested",
				workspaceId: "ws-1",
				reservationTravioId: "quote-1",
				attributionId: "attr-1",
			}),
		).toBe("meta-capi:quote:ws-1:quote-1:attr-1");
		expect(
			buildMetaCapiEventId({
				eventName: "Purchase",
				workspaceId: "ws-1",
				reservationTravioId: "res-1",
				confirmationTimestamp: "2026-06-09T10:00:00.000Z",
			}),
		).toBe("meta-capi:purchase:ws-1:res-1:2026-06-09T10:00:00.000Z");
	});

	it("inserts a pending event row and queues no duplicate on repeated event_id", async () => {
		const { admin, store } = createFakeSupabaseAdmin({ meta_capi_events: [] });
		const input = {
			workspaceId: "ws-1",
			channelId: "ch-1",
			contactId: "contact-1",
			conversationId: "conv-1",
			attributionId: "attr-1",
			datasetId: "dataset-1",
			eventName: "Lead" as const,
			eventTime: "2026-06-09T10:00:00.000Z",
			eventId: "meta-capi:lead:ws-1:conv-1:attr-1",
			userData: { ctwa_clid: "click-1" },
			customData: {},
		};

		await expect(
			queueMetaCapiEventInSupabase(admin as never, input),
		).resolves.toEqual({ id: "meta_capi_events-1", inserted: true });
		await expect(
			queueMetaCapiEventInSupabase(admin as never, input),
		).resolves.toEqual({ id: "meta_capi_events-1", inserted: false });

		expect(store.meta_capi_events).toHaveLength(1);
		expect(store.meta_capi_events[0]).toMatchObject({
			workspace_id: "ws-1",
			event_name: "Lead",
			event_id: "meta-capi:lead:ws-1:conv-1:attr-1",
			status: "pending",
			payload_hash: expect.any(String),
		});
	});

	it("records suppressed events without dispatch eligibility", async () => {
		const { admin, store } = createFakeSupabaseAdmin({ meta_capi_events: [] });

		await queueMetaCapiEventInSupabase(admin as never, {
			workspaceId: "ws-1",
			channelId: "ch-1",
			contactId: "contact-1",
			conversationId: "conv-1",
			attributionId: "attr-1",
			datasetId: "dataset-1",
			eventName: "Lead",
			eventTime: "2026-06-09T10:00:00.000Z",
			eventId: "meta-capi:lead:ws-1:conv-1:attr-1",
			userData: {},
			customData: {},
			suppressedReason: "contact_opted_out",
		});

		expect(store.meta_capi_events[0]).toMatchObject({
			status: "suppressed",
			last_error: "contact_opted_out",
		});
	});
});
