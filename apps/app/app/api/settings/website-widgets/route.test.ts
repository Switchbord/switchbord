import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const createWebsiteWidgetChannelForWorkspaceMock = vi.hoisted(() => vi.fn());
const listWebsiteWidgetChannelsForWorkspaceMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	createWebsiteWidgetChannelForWorkspace:
		createWebsiteWidgetChannelForWorkspaceMock,
	listWebsiteWidgetChannelsForWorkspace:
		listWebsiteWidgetChannelsForWorkspaceMock,
}));

import { GET, POST } from "./route";

describe("/api/settings/website-widgets", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		createWebsiteWidgetChannelForWorkspaceMock.mockReset();
		listWebsiteWidgetChannelsForWorkspaceMock.mockReset();
	});

	it("lists website widget channels for the authenticated workspace", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		listWebsiteWidgetChannelsForWorkspaceMock.mockResolvedValue([
			{
				id: "channel-1",
				provider: "website_widget",
				displayName: "Support widget",
				websiteWidget: {
					channelId: "channel-1",
					slug: "support-widget",
					isEnabled: true,
					allowedOrigins: ["https://example.com"],
				},
			},
		]);

		const response = await GET();

		expect(listWebsiteWidgetChannelsForWorkspaceMock).toHaveBeenCalledWith(
			"ws-1",
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			widgets: [
				{
					id: "channel-1",
					provider: "website_widget",
					displayName: "Support widget",
					websiteWidget: {
						channelId: "channel-1",
						slug: "support-widget",
						isEnabled: true,
						allowedOrigins: ["https://example.com"],
					},
				},
			],
		});
	});

	it("creates a widget using workspace id from auth and normalized origins", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		createWebsiteWidgetChannelForWorkspaceMock.mockResolvedValue({
			id: "channel-1",
			provider: "website_widget",
			displayName: "Support widget",
			websiteWidget: {
				channelId: "channel-1",
				slug: "support-widget",
				isEnabled: true,
				allowedOrigins: ["https://example.com"],
			},
		});
		listWebsiteWidgetChannelsForWorkspaceMock.mockResolvedValue([]);

		const response = await POST(
			new Request("http://localhost/api/settings/website-widgets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					displayName: "Support widget",
					slug: "Support_Widget",
					allowedOrigins: [
						"https://example.com/docs?ref=install",
						"https://example.com/",
					],
					isEnabled: true,
				}),
			}),
		);

		expect(createWebsiteWidgetChannelForWorkspaceMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			displayName: "Support widget",
			slug: "support-widget",
			allowedOrigins: ["https://example.com"],
			isEnabled: true,
			settings: {
				title: "Support widget",
				welcomeMessage: "Hi — how can we help?",
			},
			theme: {
				accent: "#059669",
				accentColor: "#059669",
				position: "right",
			},
		});
		expect(response.status).toBe(201);
	});

	it("accepts a valid settings.aiMode on create", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		createWebsiteWidgetChannelForWorkspaceMock.mockResolvedValue({
			id: "channel-1",
			provider: "website_widget",
			displayName: "Support widget",
			websiteWidget: {
				channelId: "channel-1",
				slug: "support-widget",
				isEnabled: true,
				allowedOrigins: [],
			},
		});
		listWebsiteWidgetChannelsForWorkspaceMock.mockResolvedValue([]);

		const response = await POST(
			new Request("http://localhost/api/settings/website-widgets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					displayName: "Support widget",
					slug: "support-widget",
					settings: {
						title: "Support widget",
						welcomeMessage: "Hi there",
						aiMode: "auto_send",
					},
				}),
			}),
		);

		expect(response.status).toBe(201);
		expect(createWebsiteWidgetChannelForWorkspaceMock).toHaveBeenCalledTimes(1);
	});

	it("rejects an invalid settings.aiMode before calling the database", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		const response = await POST(
			new Request("http://localhost/api/settings/website-widgets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					displayName: "Support widget",
					slug: "support-widget",
					settings: { aiMode: "yolo" },
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_payload" });
		expect(createWebsiteWidgetChannelForWorkspaceMock).not.toHaveBeenCalled();
	});

	it("rejects invalid origins before calling the database", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		const response = await POST(
			new Request("http://localhost/api/settings/website-widgets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					displayName: "Support widget",
					slug: "support",
					allowedOrigins: ["javascript:alert(1)"],
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "origin_invalid" });
		expect(createWebsiteWidgetChannelForWorkspaceMock).not.toHaveBeenCalled();
	});

	it("maps duplicate slug failures to a conflict response", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		createWebsiteWidgetChannelForWorkspaceMock.mockRejectedValue(
			new Error(
				'create website widget channel config: duplicate key value violates unique constraint "website_widget_channels_slug_key"',
			),
		);

		const response = await POST(
			new Request("http://localhost/api/settings/website-widgets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					displayName: "Support widget",
					slug: "support",
					allowedOrigins: ["https://example.com"],
				}),
			}),
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "widget_slug_taken" });
	});

	it("returns auth errors from access checks", async () => {
		requireChannelConfigAccessMock.mockRejectedValue(
			new Error("unauthenticated"),
		);

		const response = await GET();

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
	});
});
