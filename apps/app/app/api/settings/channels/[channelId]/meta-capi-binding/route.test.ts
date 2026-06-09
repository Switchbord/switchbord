import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const upsertMetaCapiBindingMock = vi.hoisted(() => vi.fn());
const getMetaCapiHealthSummaryMock = vi.hoisted(() => vi.fn());
const resolveMetaCapiBindingMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	getMetaCapiHealthSummary: getMetaCapiHealthSummaryMock,
	resolveMetaCapiBindingForChannel: resolveMetaCapiBindingMock,
	upsertMetaCapiBindingInSupabase: upsertMetaCapiBindingMock,
}));

describe("/api/settings/channels/[channelId]/meta-capi-binding", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		createAdminClientMock.mockReset();
		upsertMetaCapiBindingMock.mockReset();
		getMetaCapiHealthSummaryMock.mockReset();
		resolveMetaCapiBindingMock.mockReset();
		requireChannelConfigAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		createAdminClientMock.mockReturnValue({});
		upsertMetaCapiBindingMock.mockResolvedValue({
			id: "binding-1",
			workspaceId: "ws-1",
			channelId: "ch-1",
			datasetId: "dataset-1",
			enabled: true,
			dryRun: true,
		});
		resolveMetaCapiBindingMock.mockResolvedValue({
			healthStatus: "ok",
			lastVerifiedAt: "2026-06-09T09:00:00.000Z",
		});
		getMetaCapiHealthSummaryMock.mockResolvedValue({ pending: 0 });
	});

	it("requires channel config access and upserts a dry-run binding", async () => {
		const { POST } = await import("./route");
		const response = await POST(
			new Request("http://app.test", {
				method: "POST",
				body: JSON.stringify({
					datasetId: "dataset-1",
					enabled: true,
					dryRun: true,
					testEventCode: "TEST123",
				}),
			}),
			{ params: Promise.resolve({ channelId: "ch-1" }) },
		);

		expect(response.status).toBe(200);
		expect(upsertMetaCapiBindingMock).toHaveBeenCalledWith(
			{},
			expect.objectContaining({
				workspaceId: "ws-1",
				channelId: "ch-1",
				datasetId: "dataset-1",
				enabled: true,
				dryRun: true,
				testEventCode: "TEST123",
			}),
		);
	});

	it("rejects production send without a test_event_code", async () => {
		const { POST } = await import("./route");
		const response = await POST(
			new Request("http://app.test", {
				method: "POST",
				body: JSON.stringify({
					datasetId: "dataset-1",
					enabled: true,
					dryRun: false,
				}),
			}),
			{ params: Promise.resolve({ channelId: "ch-1" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "test_event_code_required_before_production_send",
		});
		expect(upsertMetaCapiBindingMock).not.toHaveBeenCalled();
	});
});
