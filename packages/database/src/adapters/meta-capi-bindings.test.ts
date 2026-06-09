import { describe, expect, it } from "vitest";
import {
	resolveMetaCapiBindingForChannel,
	upsertMetaCapiBindingInSupabase,
} from "./meta-capi-bindings";
import { createFakeSupabaseAdmin } from "./meta-capi-test-utils";

describe("Meta CAPI channel bindings", () => {
	it("returns null when no channel binding exists", async () => {
		const { admin } = createFakeSupabaseAdmin({
			channel_meta_capi_bindings: [],
			whatsapp_provider_accounts: [],
		});

		await expect(
			resolveMetaCapiBindingForChannel(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
			}),
		).resolves.toBeNull();
	});

	it("returns an enabled binding for the workspace channel", async () => {
		const { admin } = createFakeSupabaseAdmin({
			channel_meta_capi_bindings: [
				{
					id: "binding-1",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					dataset_id: "dataset-1",
					page_id: "page-1",
					waba_id: "waba-1",
					phone_number_id: "phone-1",
					enabled: true,
					dry_run: true,
					test_event_code: "TEST123",
					allowed_event_names: ["Lead", "Purchase"],
				},
			],
			whatsapp_provider_accounts: [],
		});

		const binding = await resolveMetaCapiBindingForChannel(admin as never, {
			workspaceId: "ws-1",
			channelId: "ch-1",
		});

		expect(binding).toEqual(
			expect.objectContaining({
				id: "binding-1",
				workspaceId: "ws-1",
				channelId: "ch-1",
				datasetId: "dataset-1",
				pageId: "page-1",
				enabled: true,
				dryRun: true,
				testEventCode: "TEST123",
				allowedEventNames: ["Lead", "Purchase"],
			}),
		);
	});

	it("excludes disabled bindings unless includeDisabled is set", async () => {
		const { admin } = createFakeSupabaseAdmin({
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
			whatsapp_provider_accounts: [],
		});

		await expect(
			resolveMetaCapiBindingForChannel(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
			}),
		).resolves.toBeNull();

		await expect(
			resolveMetaCapiBindingForChannel(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				includeDisabled: true,
			}),
		).resolves.toEqual(expect.objectContaining({ enabled: false }));
	});

	it("keeps channel dataset id ahead of provider-account metadata defaults", async () => {
		const { admin } = createFakeSupabaseAdmin({
			channel_meta_capi_bindings: [
				{
					id: "binding-1",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					provider_account_id: "pa-1",
					dataset_id: "channel-dataset",
					enabled: true,
					dry_run: true,
					allowed_event_names: ["Lead"],
				},
			],
			whatsapp_provider_accounts: [
				{
					id: "pa-1",
					workspace_id: "ws-1",
					metadata: { metaCapiDatasetId: "provider-dataset" },
				},
			],
		});

		await expect(
			resolveMetaCapiBindingForChannel(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
			}),
		).resolves.toEqual(
			expect.objectContaining({ datasetId: "channel-dataset" }),
		);
	});

	it("upserts a dry-run binding and refuses production enablement without a dataset", async () => {
		const { admin, store } = createFakeSupabaseAdmin({
			channels: [
				{
					id: "ch-1",
					workspace_id: "ws-1",
					provider_account_id: null,
					waba_id: "waba-1",
					phone_number_id: "phone-1",
				},
			],
			channel_meta_capi_bindings: [],
			whatsapp_provider_accounts: [],
		});

		await expect(
			upsertMetaCapiBindingInSupabase(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				datasetId: " ",
				enabled: true,
				dryRun: false,
			}),
		).rejects.toThrow("meta_capi_dataset_id_required");

		await expect(
			upsertMetaCapiBindingInSupabase(admin as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				datasetId: "dataset-1",
				enabled: true,
				dryRun: false,
			}),
		).rejects.toThrow("meta_capi_binding_verification_required");

		const binding = await upsertMetaCapiBindingInSupabase(admin as never, {
			workspaceId: "ws-1",
			channelId: "ch-1",
			datasetId: "dataset-1",
			enabled: true,
			dryRun: true,
			allowedEventNames: ["Lead"],
		});

		expect(binding).toEqual(
			expect.objectContaining({
				datasetId: "dataset-1",
				enabled: true,
				dryRun: true,
			}),
		);
		expect(store.channel_meta_capi_bindings).toHaveLength(1);
	});
});
