import { secureApiWithWorkspaceLimit, securePublicApi } from "@repo/security";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getWidgetConfig } from "../app/api/v1/widgets/[slug]/config/route";
import {
	GET as getWidgetMessages,
	POST as postWidgetMessage,
} from "../app/api/v1/widgets/[slug]/messages/route";
import { POST as postWidgetSession } from "../app/api/v1/widgets/[slug]/sessions/route";
import { GET as getDirectChat } from "../app/chat/[slug]/route";
import { GET as getWidgetEmbed } from "../app/widgets/[slug]/embed.js/route";
import { GET as getWidgetFrame } from "../app/widgets/[slug]/frame/route";
import { middleware } from "../middleware";

const db = await import("@repo/database");

const widget = {
	id: "channel-widget-1",
	provider: "website_widget" as const,
	displayName: "Website chat",
	phoneNumberId: "",
	wabaId: "",
	phoneNumberE164: "",
	channelType: "production" as const,
	isActive: true,
	marketingSendMode: "cloud_api" as const,
	mmApiTosSigned: false,
	mmApiTosSignedAt: null,
	mmApiMessageActivitySharing: true,
	websiteWidget: {
		slug: "switchbord-support",
		isEnabled: true,
		allowedOrigins: ["https://switchbord.ai"],
		theme: { accent: "#111827" },
		settings: { welcomeMessage: "How can we help?" },
		forms: { prechat: { enabled: false } },
	},
};

const request = (url: string, init: RequestInit = {}) =>
	new Request(url, {
		...init,
		headers: {
			"content-type": "application/json",
			"x-switchbord-workspace-id": "ws-1",
			...(init.headers as Record<string, string> | undefined),
		},
	});

const publicRequest = (url: string, init: RequestInit = {}) =>
	new Request(url, {
		...init,
		headers: {
			"content-type": "application/json",
			...(init.headers as Record<string, string> | undefined),
		},
	});

const params = { params: Promise.resolve({ slug: "switchbord-support" }) };

describe("website widget public API", () => {
	beforeEach(() => {
		vi.mocked(db.getWebsiteWidgetChannelBySlugForWorkspace).mockResolvedValue(
			widget,
		);
		vi.mocked(db.getWebsiteWidgetChannelPublicBySlug).mockResolvedValue({
			...widget,
			websiteWidget: { ...widget.websiteWidget, workspaceId: "ws-1" },
		});
		vi.mocked(db.createWebsiteWidgetSessionForWorkspace).mockResolvedValue({
			sessionId: "11111111-1111-4111-8111-111111111111",
			sessionToken: "wws_test_token_1234567890",
			visitorId: "visitor-row-1",
			contactId: "contact-1",
			conversationId: "conversation-1",
			channelId: "channel-widget-1",
			startedAt: "2026-05-05T23:30:00.000Z",
		});
		vi.mocked(
			db.appendWebsiteWidgetVisitorMessageForWorkspace,
		).mockResolvedValue({
			id: "message-1",
			clientMessageId: "client-1",
			sessionId: "11111111-1111-4111-8111-111111111111",
			visitorId: "visitor-row-1",
			conversationId: "conversation-1",
			channelId: "channel-widget-1",
			direction: "inbound",
			text: "Hello",
			status: "accepted",
			createdAt: "2026-05-05T23:31:00.000Z",
		});
		vi.mocked(db.listWebsiteWidgetMessagesForWorkspace).mockResolvedValue([
			{
				id: "message-1",
				clientMessageId: "client-1",
				direction: "inbound",
				text: "Hello",
				status: "accepted",
				authorLabel: null,
				createdAt: "2026-05-05T23:31:00.000Z",
			},
		]);
		vi.mocked(securePublicApi).mockResolvedValue(undefined);
		vi.mocked(secureApiWithWorkspaceLimit).mockResolvedValue(undefined);
	});

	it("returns safe widget config for an allowed origin", async () => {
		const response = await getWidgetConfig(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/config",
				{
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
					},
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as { data: { slug: string } };
		expect(body.data.slug).toBe("switchbord-support");
		expect(db.getWebsiteWidgetChannelBySlugForWorkspace).toHaveBeenCalledWith(
			"ws-1",
			"switchbord-support",
		);
		expect(securePublicApi).toHaveBeenCalled();
		expect(secureApiWithWorkspaceLimit).toHaveBeenCalledWith(
			expect.any(Request),
			"ws-1",
			expect.objectContaining({ requestsPerMinute: 120 }),
		);
	});

	it("allows widget API CORS preflight and passthrough for deploy-site origins", async () => {
		const preflight = await middleware(
			new NextRequest(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages",
				{
					method: "OPTIONS",
					headers: {
						origin: "https://switchbord.ai",
						"access-control-request-method": "POST",
					},
				},
			),
		);
		const previousInternalApiKey = process.env.INTERNAL_API_KEY;
		process.env.INTERNAL_API_KEY = "test-internal-key";
		const passthrough = await middleware(
			new NextRequest(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages",
				{
					method: "POST",
					headers: { origin: "https://switchbord.ai" },
				},
			),
		);
		process.env.INTERNAL_API_KEY = previousInternalApiKey;

		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe(
			"https://switchbord.ai",
		);
		expect(passthrough.headers.get("access-control-allow-origin")).toBe(
			"https://switchbord.ai",
		);
	});

	it("resolves enabled widgets by globally unique slug without a workspace hint", async () => {
		const response = await getWidgetConfig(
			publicRequest(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/config",
				{
					headers: {
						origin: "https://switchbord.ai",
					},
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		expect(db.getWebsiteWidgetChannelPublicBySlug).toHaveBeenCalledWith(
			"switchbord-support",
		);
		expect(secureApiWithWorkspaceLimit).toHaveBeenCalledWith(
			expect.any(Request),
			"ws-1",
			expect.objectContaining({ requestsPerMinute: 120 }),
		);
	});

	it("fails closed for disallowed origins", async () => {
		const response = await getWidgetConfig(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/config",
				{
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://evil.example",
					},
				},
			),
			params,
		);

		expect(response.status).toBe(403);
	});

	it("does not trust a spoofed widget-origin header from cross-origin callers", async () => {
		const response = await postWidgetSession(
			publicRequest(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/sessions",
				{
					method: "POST",
					headers: {
						origin: "https://evil.example",
						"x-switchbord-widget-origin": "https://switchbord.ai",
					},
					body: JSON.stringify({ pageUrl: "https://evil.example" }),
				},
			),
			params,
		);

		expect(response.status).toBe(403);
		expect(db.createWebsiteWidgetSessionForWorkspace).not.toHaveBeenCalled();
	});

	it("creates a persisted visitor session envelope", async () => {
		const response = await postWidgetSession(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/sessions",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
						"user-agent": "vitest",
					},
					body: JSON.stringify({
						visitorId: "browser-visitor-1",
						name: "Ada Visitor",
						email: "ada@example.com",
						pageUrl: "https://switchbord.ai/pricing",
					}),
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			data: { visitorId: string; sessionId: string; sessionToken: string };
		};
		expect(body.data.visitorId).toBe("visitor-row-1");
		expect(body.data.sessionId).toBe("11111111-1111-4111-8111-111111111111");
		expect(body.data.sessionToken).toBe("wws_test_token_1234567890");
		expect(db.createWebsiteWidgetSessionForWorkspace).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				channelId: "channel-widget-1",
				externalVisitorId: "browser-visitor-1",
				displayName: "Ada Visitor",
				email: "ada@example.com",
				origin: "https://switchbord.ai",
				userAgent: "vitest",
			}),
		);
	});

	it("persists a visitor message with the opaque session token", async () => {
		const response = await postWidgetMessage(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
					},
					body: JSON.stringify({
						sessionId: "11111111-1111-4111-8111-111111111111",
						sessionToken: "wws_test_token_1234567890",
						text: "Hello",
						clientMessageId: "client-1",
					}),
				},
			),
			params,
		);

		expect(response.status).toBe(201);
		const body = (await response.json()) as {
			data: { id: string; text: string; status: string };
		};
		expect(body.data.id).toBe("message-1");
		expect(body.data.text).toBe("Hello");
		expect(body.data.status).toBe("accepted");
		expect(
			db.appendWebsiteWidgetVisitorMessageForWorkspace,
		).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			channelId: "channel-widget-1",
			sessionId: "11111111-1111-4111-8111-111111111111",
			sessionToken: "wws_test_token_1234567890",
			text: "Hello",
			clientMessageId: "client-1",
		});
	});

	it("lists visitor transcript messages with the opaque session token", async () => {
		const response = await getWidgetMessages(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages?sessionId=11111111-1111-4111-8111-111111111111&sessionToken=wws_test_token_1234567890",
				{
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
					},
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			data: Array<{ id: string; text: string }>;
		};
		expect(body.data).toEqual([
			expect.objectContaining({ id: "message-1", text: "Hello" }),
		]);
		expect(db.listWebsiteWidgetMessagesForWorkspace).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				channelId: "channel-widget-1",
				sessionId: "11111111-1111-4111-8111-111111111111",
				sessionToken: "wws_test_token_1234567890",
			}),
		);
	});

	it("serves an async embed loader with stable SDK commands and iframe isolation", async () => {
		const response = await getWidgetEmbed(
			publicRequest(
				"https://api.switchbord.ai/widgets/switchbord-support/embed.js",
				{
					headers: { origin: "https://switchbord.ai" },
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/javascript");
		expect(response.headers.get("cache-control")).toContain("max-age=300");
		const script = await response.text();
		expect(script).toContain("SwitchbordWidget");
		expect(script).toContain("switchbord-widget-iframe-switchbord-support");
		expect(script).toContain("/widgets/switchbord-support/frame");
		expect(script).toContain("open:open");
		expect(script).toContain("on:function");
		expect(script).toContain("postMessage");
	});

	it("serves an iframe runtime that can create sessions, send messages, and poll transcript", async () => {
		const response = await getWidgetFrame(
			publicRequest(
				"https://api.switchbord.ai/widgets/switchbord-support/frame?embed=1",
				{
					headers: { referer: "https://switchbord.ai/pricing" },
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		const html = await response.text();
		expect(html).toContain("Switchbord support");
		expect(html).toContain("apiBase+'/sessions'");
		expect(html).toContain("x-switchbord-widget-origin");
		expect(html).toContain("https://switchbord.ai");
		expect(html).toContain("apiBase+'/messages'");
		expect(html).toContain("setInterval(loadMessages, 3000)");
		expect(html).toContain("parent.postMessage");
		expect(html).toContain("switchbord-widget-frame");
		expect(html).not.toContain("<script src=");
	});

	it("serves a direct chat page without iframe chrome", async () => {
		const response = await getDirectChat(
			publicRequest("https://api.switchbord.ai/chat/switchbord-support"),
			params,
		);

		expect(response.status).toBe(200);
		const html = await response.text();
		expect(html).toContain("Switchbord support");
		expect(html).toContain("How can we help?");
		expect(html).toContain("apiBase+'/sessions'");
		expect(html).toContain("x-switchbord-direct-chat");
		expect(response.headers.get("content-security-policy")).toContain(
			"frame-ancestors 'none'",
		);
		expect(html).not.toContain("switchbord-widget-launcher");
	});
});
