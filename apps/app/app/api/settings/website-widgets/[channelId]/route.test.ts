import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const listWebsiteWidgetChannelsForWorkspaceMock = vi.hoisted(() => vi.fn());
const updateWebsiteWidgetChannelForWorkspaceMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	listWebsiteWidgetChannelsForWorkspace:
		listWebsiteWidgetChannelsForWorkspaceMock,
	updateWebsiteWidgetChannelForWorkspace:
		updateWebsiteWidgetChannelForWorkspaceMock,
}));

import { PATCH } from "./route";

const context = {
	params: Promise.resolve({ channelId: "channel-1" }),
};

describe("PATCH /api/settings/website-widgets/[channelId]", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		listWebsiteWidgetChannelsForWorkspaceMock.mockReset();
		updateWebsiteWidgetChannelForWorkspaceMock.mockReset();
	});

	it("updates widget settings using auth workspace and route channel id", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWebsiteWidgetChannelForWorkspaceMock.mockResolvedValue({
			id: "channel-1",
			provider: "website_widget",
			displayName: "Help desk",
			websiteWidget: {
				channelId: "channel-1",
				slug: "help-desk",
				isEnabled: false,
				allowedOrigins: ["https://example.com"],
				settings: { title: "Help desk" },
				theme: { accent: "#047857", accentColor: "#047857", position: "left" },
			},
		});
		listWebsiteWidgetChannelsForWorkspaceMock.mockResolvedValue([]);

		const response = await PATCH(
			new Request("http://localhost/api/settings/website-widgets/channel-1", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					displayName: "Help desk",
					slug: "Help_Desk",
					isEnabled: false,
					allowedOrigins: ["https://example.com/docs"],
					settings: { title: "Help desk" },
					theme: {
						accent: "#047857",
						accentColor: "#047857",
						position: "left",
					},
				}),
			}),
			context,
		);

		expect(updateWebsiteWidgetChannelForWorkspaceMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			channelId: "channel-1",
			displayName: "Help desk",
			slug: "help-desk",
			isEnabled: false,
			allowedOrigins: ["https://example.com"],
			settings: { title: "Help desk" },
			theme: { accent: "#047857", accentColor: "#047857", position: "left" },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			widget: {
				id: "channel-1",
				provider: "website_widget",
				displayName: "Help desk",
				websiteWidget: {
					channelId: "channel-1",
					slug: "help-desk",
					isEnabled: false,
					allowedOrigins: ["https://example.com"],
					settings: { title: "Help desk" },
					theme: {
						accent: "#047857",
						accentColor: "#047857",
						position: "left",
					},
				},
			},
			widgets: [],
		});
	});

	it("accepts a valid settings.aiMode and passes it to the update", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWebsiteWidgetChannelForWorkspaceMock.mockResolvedValue({
			id: "channel-1",
			provider: "website_widget",
			displayName: "Help desk",
			websiteWidget: {
				channelId: "channel-1",
				slug: "help-desk",
				isEnabled: true,
				allowedOrigins: [],
				settings: { title: "Help desk", aiMode: "draft" },
			},
		});
		listWebsiteWidgetChannelsForWorkspaceMock.mockResolvedValue([]);

		const response = await PATCH(
			new Request("http://localhost/api/settings/website-widgets/channel-1", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					settings: { title: "Help desk", aiMode: "draft" },
				}),
			}),
			context,
		);

		expect(updateWebsiteWidgetChannelForWorkspaceMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			channelId: "channel-1",
			settings: { title: "Help desk", aiMode: "draft" },
		});
		expect(response.status).toBe(200);
	});

	it("rejects an invalid settings.aiMode with invalid_payload", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		const response = await PATCH(
			new Request("http://localhost/api/settings/website-widgets/channel-1", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					settings: { aiMode: "yolo" },
				}),
			}),
			context,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_payload" });
		expect(updateWebsiteWidgetChannelForWorkspaceMock).not.toHaveBeenCalled();
	});

	it("rejects empty update payloads", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		const response = await PATCH(
			new Request("http://localhost/api/settings/website-widgets/channel-1", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			}),
			context,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_payload" });
		expect(updateWebsiteWidgetChannelForWorkspaceMock).not.toHaveBeenCalled();
	});

	it("maps missing widget updates to 404", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWebsiteWidgetChannelForWorkspaceMock.mockRejectedValue(
			new Error("workspace_channel_not_found"),
		);

		const response = await PATCH(
			new Request("http://localhost/api/settings/website-widgets/channel-1", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ displayName: "Support" }),
			}),
			context,
		);

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "widget_not_found" });
	});

	it("maps forbidden access checks", async () => {
		requireChannelConfigAccessMock.mockRejectedValue(new Error("forbidden"));

		const response = await PATCH(
			new Request("http://localhost/api/settings/website-widgets/channel-1", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ displayName: "Support" }),
			}),
			context,
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "forbidden" });
	});
});
