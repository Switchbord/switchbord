import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabaseAdmin } from "./meta-capi-test-utils";

const readWorkspaceSecretMock = vi.hoisted(() =>
	vi.fn(async () => "meta-token"),
);

vi.mock("../vault-store", () => ({
	readWorkspaceSecret: readWorkspaceSecretMock,
}));

vi.mock("../../keys", () => ({
	keys: () => ({ WHATSAPP_META_ACCESS_TOKEN: undefined }),
}));

vi.mock("@repo/whatsapp", () => ({
	resolveProviderApiVersion: () => "v25.0",
}));

import { dispatchMetaCapiEventInSupabase } from "./meta-capi-dispatch";

const fetchMock = vi.fn();

const baseStore = () => ({
	meta_capi_events: [
		{
			id: "event-row-1",
			workspace_id: "ws-1",
			channel_id: "ch-1",
			contact_id: "contact-1",
			conversation_id: "conv-1",
			attribution_id: "attr-1",
			dataset_id: "dataset-1",
			event_name: "Lead",
			event_time: "2026-06-09T10:00:00.000Z",
			event_id: "event-1",
			user_data: { ctwa_clid: "click-1" },
			custom_data: {},
			status: "pending",
			attempt_count: 0,
			max_attempts: 5,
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
			dry_run: false,
			test_event_code: null,
			allowed_event_names: ["Lead"],
			health_status: "ok",
			last_verified_at: "2026-06-09T09:00:00.000Z",
		},
	],
	whatsapp_provider_accounts: [],
});

beforeEach(() => {
	fetchMock.mockReset();
	readWorkspaceSecretMock.mockReset();
	readWorkspaceSecretMock.mockResolvedValue("meta-token");
	vi.stubGlobal("fetch", fetchMock);
});

describe("dispatchMetaCapiEventInSupabase", () => {
	it("dry-run binding marks event dry_run and does not call fetch", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			...baseStore(),
			channel_meta_capi_bindings: [
				{ ...baseStore().channel_meta_capi_bindings[0], dry_run: true },
			],
		});

		await expect(
			dispatchMetaCapiEventInSupabase(admin as never, {
				eventId: "event-row-1",
				workspaceId: "ws-1",
			}),
		).resolves.toEqual({
			status: "dry_run",
			summary: "dry-run Meta CAPI Lead event event-1",
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(store.meta_capi_events[0]).toMatchObject({
			status: "dry_run",
			meta_response: expect.objectContaining({ dryRun: true }),
		});
	});

	it("posts to Graph with Authorization header and marks sent on HTTP 200", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({ events_received: 1 }),
		});
		const { admin, store } = createFakeSupabaseAdmin(baseStore());

		await expect(
			dispatchMetaCapiEventInSupabase(admin as never, {
				eventId: "event-row-1",
				workspaceId: "ws-1",
			}),
		).resolves.toEqual({
			status: "sent",
			summary: "sent Meta CAPI Lead event event-1",
		});

		const [url, options] = fetchMock.mock.calls[0];
		expect(String(url)).toBe(
			"https://graph.facebook.com/v25.0/dataset-1/events",
		);
		expect(String(url)).not.toContain("access_token");
		expect(options).toMatchObject({
			method: "POST",
			headers: expect.objectContaining({ Authorization: "Bearer meta-token" }),
		});
		expect(store.meta_capi_events[0]).toMatchObject({
			status: "sent",
			meta_response: { events_received: 1 },
		});
	});

	it("keeps HTTP 5xx retryable and records the failure", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 503,
			text: async () => "temporary outage",
		});
		const { admin, store } = createFakeSupabaseAdmin(baseStore());

		await expect(
			dispatchMetaCapiEventInSupabase(admin as never, {
				eventId: "event-row-1",
				workspaceId: "ws-1",
			}),
		).rejects.toThrow("meta_capi_retryable_503");
		expect(store.meta_capi_events[0]).toMatchObject({
			status: "pending",
			attempt_count: 1,
			last_error: expect.stringContaining("graph_503"),
		});
	});

	it("marks HTTP 4xx policy/auth errors failed", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 400,
			text: async () => JSON.stringify({ error: { message: "bad dataset" } }),
		});
		const { admin, store } = createFakeSupabaseAdmin(baseStore());

		await expect(
			dispatchMetaCapiEventInSupabase(admin as never, {
				eventId: "event-row-1",
				workspaceId: "ws-1",
			}),
		).resolves.toEqual({
			status: "failed",
			summary: expect.stringContaining("failed Meta CAPI Lead event event-1"),
		});
		expect(store.meta_capi_events[0]).toMatchObject({
			status: "failed",
			attempt_count: 1,
			last_error: expect.stringContaining("graph_400"),
		});
	});

	it("requires the outbox workspace boundary for event lookup", async () => {
		const { admin } = createFakeSupabaseAdmin(baseStore());

		await expect(
			dispatchMetaCapiEventInSupabase(admin as never, {
				eventId: "event-row-1",
				workspaceId: "ws-other",
			}),
		).rejects.toThrow("meta_capi_event_not_found:event-row-1");
	});
});
