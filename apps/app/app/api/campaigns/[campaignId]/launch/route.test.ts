import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const launchCampaignMock = vi.hoisted(() => vi.fn());
const requireCampaignLaunchAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	launchCampaign: launchCampaignMock,
}));

vi.mock("@/lib/settings-auth", () => ({
	requireCampaignLaunchAccess: requireCampaignLaunchAccessMock,
}));

const request = (body: unknown) =>
	new Request("http://localhost/api/campaigns/campaign-1/launch", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const params = { params: Promise.resolve({ campaignId: "campaign-1" }) };

describe("POST /api/campaigns/[campaignId]/launch", () => {
	beforeEach(() => {
		launchCampaignMock.mockReset();
		requireCampaignLaunchAccessMock.mockReset();
	});

	it("requires campaign launch access", async () => {
		requireCampaignLaunchAccessMock.mockRejectedValue(new Error("forbidden"));

		const response = await POST(
			request({ confirm: "LAUNCH", acknowledgedRecipientCount: 2 }),
			params,
		);

		expect(response.status).toBe(403);
		expect(launchCampaignMock).not.toHaveBeenCalled();
	});

	it("launches a campaign for authorized admins", async () => {
		requireCampaignLaunchAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
			role: "admin",
		});
		launchCampaignMock.mockResolvedValue({
			id: "campaign-1",
			status: "running",
		});

		const response = await POST(
			request({ confirm: "LAUNCH", acknowledgedRecipientCount: 2 }),
			params,
		);

		expect(response.status).toBe(200);
		expect(launchCampaignMock).toHaveBeenCalledWith("campaign-1", "ws-1", {
			expectedQueuedRecipientCount: 2,
		});
	});
});
