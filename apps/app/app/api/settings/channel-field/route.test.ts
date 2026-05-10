import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const updateChannelSettingsMock = vi.hoisted(() => vi.fn());
const adminFromMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: () => ({ from: adminFromMock }),
	getSettingsOverview: getSettingsOverviewMock,
	updateChannelSettings: updateChannelSettingsMock,
}));

import { POST } from "./route";

const mockAgentLookup = (result: {
	readonly data: unknown;
	readonly error: unknown;
}) => {
	const maybeSingle = vi.fn().mockResolvedValue(result);
	const query = {
		select: vi.fn(() => query),
		eq: vi.fn(() => query),
		maybeSingle,
	};
	adminFromMock.mockReturnValue(query);
	return query;
};

describe("POST /api/settings/channel-field", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateChannelSettingsMock.mockReset();
		adminFromMock.mockReset();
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

	it("preserves the existing auto-reply agent when updating mode", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "off",
				autoReplyAgentId: "agent-1",
			},
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyMode: "draft", autoReplyAgentId: "agent-1" },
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
				autoReplyAgentId: "agent-1",
			}),
		);
	});

	it("accepts a same-workspace active auto-reply agent", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "draft",
				autoReplyAgentId: null,
			},
		});
		mockAgentLookup({ data: { id: "agent-1", is_active: true }, error: null });
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyAgentId: "agent-1" },
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ field: "autoReplyAgentId", value: "agent-1" }),
			}),
		);

		expect(response.status).toBe(200);
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				autoReplyMode: "draft",
				autoReplyAgentId: "agent-1",
			}),
		);
	});

	it("rejects auto-reply agents outside the caller workspace", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "draft",
				autoReplyAgentId: null,
			},
		});
		mockAgentLookup({ data: null, error: null });

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					field: "autoReplyAgentId",
					value: "foreign-agent",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "auto_reply_agent_not_found",
		});
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
	});

	it("clears the auto-reply agent without requiring an agent lookup", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "draft",
				autoReplyAgentId: "agent-1",
			},
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyAgentId: null },
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ field: "autoReplyAgentId", value: "" }),
			}),
		);

		expect(response.status).toBe(200);
		expect(adminFromMock).not.toHaveBeenCalled();
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({ autoReplyAgentId: null }),
		);
	});
});
