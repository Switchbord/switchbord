import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const updateChannelSettingsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	getSettingsOverview: getSettingsOverviewMock,
	updateChannelSettings: updateChannelSettingsMock,
}));

import { POST } from "./route";

describe("POST /api/settings/channel-field", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateChannelSettingsMock.mockReset();
	});

	it("rejects generic Response AI auto-send mode in SaaS by default", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+15551234567",
			},
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					field: "autoReplyMode",
					value: "auto_send",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "auto_reply_auto_send_disabled",
		});
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
	});

	it("still accepts draft mode", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+15551234567",
			},
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyMode: "draft" },
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					field: "autoReplyMode",
					value: "draft",
				}),
			}),
		);

		expect(response.status).toBe(200);
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "workspace-1",
				autoReplyMode: "draft",
			}),
		);
	});
});
