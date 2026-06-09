import { describe, expect, it } from "vitest";
import { queueLeadCapiEventForAttribution } from "./meta-capi-lead-events";
import { createFakeSupabaseAdmin } from "./meta-capi-test-utils";

describe("Meta CAPI Lead events", () => {
	it("queues a Lead ledger row and dispatch job from CTWA attribution", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "ws-1",
					phone_e164: "+155****4567",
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
					allowed_event_names: ["Lead"],
				},
			],
			meta_capi_events: [],
			outbox_jobs: [],
			whatsapp_provider_accounts: [],
		});

		await expect(
			queueLeadCapiEventForAttribution(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				contactId: "contact-1",
				conversationId: "conv-1",
				attributionId: "attr-1",
				ctwaClid: "click-1",
				waId: "+155****4567",
				eventTime: "2026-06-09T10:00:00.000Z",
			}),
		).resolves.toEqual({
			queued: true,
			eventId: "meta-capi:lead:ws-1:conv-1:attr-1",
			ledgerId: "meta_capi_events-1",
		});

		expect(store.meta_capi_events[0]).toMatchObject({
			event_name: "Lead",
			event_id: "meta-capi:lead:ws-1:conv-1:attr-1",
			user_data: expect.objectContaining({
				ctwa_clid: "click-1",
				page_id: "page-1",
				ph: expect.any(String),
			}),
		});
		expect(store.outbox_jobs[0]).toMatchObject({
			job_type: "meta.capi.dispatch",
			dedupe_key: "meta.capi.dispatch:meta-capi:lead:ws-1:conv-1:attr-1",
		});
	});

	it("does not queue when the binding is disabled", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			channel_meta_capi_bindings: [
				{
					id: "binding-1",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					dataset_id: "dataset-1",
					enabled: false,
					dry_run: true,
					allowed_event_names: ["Lead"],
				},
			],
			meta_capi_events: [],
			outbox_jobs: [],
			whatsapp_provider_accounts: [],
		});

		await expect(
			queueLeadCapiEventForAttribution(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				contactId: "contact-1",
				conversationId: "conv-1",
				attributionId: "attr-1",
				ctwaClid: "click-1",
				waId: null,
				eventTime: "2026-06-09T10:00:00.000Z",
			}),
		).resolves.toEqual({
			queued: false,
			reason: "meta_capi_binding_not_enabled",
		});
		expect(store.meta_capi_events).toHaveLength(0);
		expect(store.outbox_jobs).toHaveLength(0);
	});

	it("records suppressed leads for opted-out contacts without dispatching", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "ws-1",
					phone_e164: "+155****4567",
					consent_state: "opted_out",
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
					allowed_event_names: ["Lead"],
				},
			],
			meta_capi_events: [],
			outbox_jobs: [],
			whatsapp_provider_accounts: [],
		});

		await expect(
			queueLeadCapiEventForAttribution(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				contactId: "contact-1",
				conversationId: "conv-1",
				attributionId: "attr-1",
				ctwaClid: "click-1",
				waId: null,
				eventTime: "2026-06-09T10:00:00.000Z",
			}),
		).resolves.toEqual({ queued: false, reason: "contact_opted_out" });

		expect(store.meta_capi_events[0]).toMatchObject({
			event_name: "Lead",
			status: "suppressed",
			last_error: "contact_opted_out",
			user_data: {},
		});
		expect(store.outbox_jobs).toHaveLength(0);
	});
});
