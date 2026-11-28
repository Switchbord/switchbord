import { secureApiWithWorkspaceLimit, securePublicApi } from "@repo/security";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getWidgetConfig } from "../app/api/v1/widgets/[slug]/config/route";
import { POST as postWidgetIdentity } from "../app/api/v1/widgets/[slug]/identity/route";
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
		// The adapters always resolve the widget's own workspace.
		workspaceId: "ws-1",
		slug: "switchbord-support",
		isEnabled: true,
		allowedOrigins: ["https://switchbord.ai"],
		theme: { accent: "#111827" },
		settings: { welcomeMessage: "How can we help?" },
		forms: { prechat: { enabled: false } },
		identityMode: "signed_hmac" as const,
		identityTokenTtlSeconds: 900,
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
			identityState: "anonymous",
		});
		vi.mocked(
			db.updateWebsiteWidgetVisitorIdentityForWorkspace,
		).mockResolvedValue({
			session: {
				sessionId: "11111111-1111-4111-8111-111111111111",
				sessionToken: "wws_test_token_1234567890",
				visitorId: "visitor-row-verified",
				contactId: "contact-verified",
				conversationId: "conversation-verified",
				channelId: "channel-widget-1",
				startedAt: "2026-05-05T23:30:00.000Z",
				identityState: "verified",
				verifiedExternalId: "customer-123",
			},
			messages: [],
		});
		vi.mocked(db.readWorkspaceSecret).mockResolvedValue("widget-secret-123456");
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

	it("does not spend a workspace's widget rate limit on a slug that does not resolve", async () => {
		vi.mocked(secureApiWithWorkspaceLimit).mockClear();
		vi.mocked(
			db.getWebsiteWidgetChannelBySlugForWorkspace,
		).mockResolvedValueOnce(null);
		vi.mocked(db.getWebsiteWidgetChannelPublicBySlug).mockResolvedValueOnce(
			null,
		);
		const bogus = { params: Promise.resolve({ slug: "no-such-widget" }) };
		const url =
			"https://api.switchbord.ai/api/v1/widgets/no-such-widget/config";

		const hinted = await getWidgetConfig(
			request(url, {
				headers: {
					"x-switchbord-workspace-id": "ws-victim",
					origin: "https://switchbord.ai",
				},
			}),
			bogus,
		);
		const unhinted = await getWidgetConfig(
			publicRequest(url, { headers: { origin: "https://switchbord.ai" } }),
			bogus,
		);

		expect(hinted.status).toBe(404);
		expect(await hinted.json()).toEqual({ error: "widget_not_found" });
		expect(unhinted.status).toBe(404);
		expect(db.getWebsiteWidgetChannelBySlugForWorkspace).toHaveBeenCalledWith(
			"ws-victim",
			"no-such-widget",
		);
		expect(securePublicApi).toHaveBeenCalled();
		expect(secureApiWithWorkspaceLimit).not.toHaveBeenCalled();
	});

	it("keys the widget rate limit on the widget's workspace, not the header", async () => {
		vi.mocked(secureApiWithWorkspaceLimit).mockClear();
		vi.mocked(
			db.getWebsiteWidgetChannelBySlugForWorkspace,
		).mockResolvedValueOnce({
			...widget,
			websiteWidget: { ...widget.websiteWidget, workspaceId: "ws-widget" },
		});

		const response = await getWidgetConfig(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/config",
				{
					headers: {
						"x-switchbord-workspace-id": "ws-header",
						origin: "https://switchbord.ai",
					},
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		expect(secureApiWithWorkspaceLimit).toHaveBeenCalledTimes(1);
		expect(secureApiWithWorkspaceLimit).toHaveBeenCalledWith(
			expect.any(Request),
			"ws-widget",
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

	it("requires signed identity before anonymous message routes when configured", async () => {
		vi.mocked(db.getWebsiteWidgetChannelBySlugForWorkspace).mockResolvedValue({
			...widget,
			websiteWidget: {
				...widget.websiteWidget,
				identityMode: "signed_hmac",
				identityRequired: true,
			},
		});
		const sessionResponse = await postWidgetSession(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/sessions",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
					},
					body: JSON.stringify({ anonymousId: "anon-1" }),
				},
			),
			params,
		);
		const messageResponse = await postWidgetMessage(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
						"x-switchbord-session-token": "wws_test_token_1234567890",
					},
					body: JSON.stringify({
						sessionId: "11111111-1111-4111-8111-111111111111",
						text: "Hello",
					}),
				},
			),
			params,
		);

		expect(sessionResponse.status).toBe(200);
		expect(messageResponse.status).toBe(403);
		expect(db.createWebsiteWidgetSessionForWorkspace).toHaveBeenCalledWith(
			expect.objectContaining({ anonymousId: "anon-1" }),
		);
		expect(
			db.appendWebsiteWidgetVisitorMessageForWorkspace,
		).not.toHaveBeenCalled();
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

	it("accepts unsigned visitor attributes without marking them verified", async () => {
		const response = await postWidgetIdentity(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/identity",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
						authorization: "Bearer wws_test_token_1234567890",
					},
					body: JSON.stringify({
						action: "setVisitor",
						sessionId: "11111111-1111-4111-8111-111111111111",
						visitor: {
							anonymousId: "anon-1",
							name: "Unsigned Ada",
							email: "unsigned@example.com",
						},
						attributes: { plan: "free" },
					}),
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		expect(
			db.updateWebsiteWidgetVisitorIdentityForWorkspace,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "setVisitor",
				anonymousId: "anon-1",
				displayName: "Unsigned Ada",
				email: "unsigned@example.com",
				verifiedIdentity: undefined,
			}),
		);
	});

	it("verifies signed widget login before updating visitor identity", async () => {
		const { createHmac } = await import("node:crypto");
		const header = Buffer.from(
			JSON.stringify({ alg: "HS256", typ: "JWT" }),
		).toString("base64url");
		const payload = Buffer.from(
			JSON.stringify({
				sub: "customer-123",
				email: "ada@example.com",
				name: "Ada Lovelace",
				aud: "switchbord-support",
				workspace_id: "ws-1",
				channel_id: "channel-widget-1",
				iat: Math.floor(Date.now() / 1000),
				exp: Math.floor(Date.now() / 1000) + 300,
			}),
		).toString("base64url");
		const signature = createHmac("sha256", "widget-secret-123456")
			.update(`${header}.${payload}`)
			.digest("base64url");

		const response = await postWidgetIdentity(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/identity",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
						"x-switchbord-session-token": "wws_test_token_1234567890",
					},
					body: JSON.stringify({
						action: "login",
						sessionId: "11111111-1111-4111-8111-111111111111",
						token: `${header}.${payload}.${signature}`,
					}),
				},
			),
			params,
		);

		expect(response.status).toBe(200);
		expect(db.readWorkspaceSecret).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			kind: "widget-identity-secret",
		});
		expect(
			db.updateWebsiteWidgetVisitorIdentityForWorkspace,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "login",
				verifiedIdentity: expect.objectContaining({
					externalId: "customer-123",
					email: "ada@example.com",
					name: "Ada Lovelace",
				}),
			}),
		);
	});

	it("rejects invalid signed widget login before touching visitor identity", async () => {
		vi.mocked(db.updateWebsiteWidgetVisitorIdentityForWorkspace).mockClear();
		const response = await postWidgetIdentity(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/identity",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
						authorization: "Bearer wws_test_token_1234567890",
					},
					body: JSON.stringify({
						action: "login",
						sessionId: "11111111-1111-4111-8111-111111111111",
						token: "bad.token.value.with-enough-length",
					}),
				},
			),
			params,
		);

		expect(response.status).toBe(401);
		expect(
			db.updateWebsiteWidgetVisitorIdentityForWorkspace,
		).not.toHaveBeenCalled();
	});

	it("persists a visitor message with the opaque session token header", async () => {
		const response = await postWidgetMessage(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages",
				{
					method: "POST",
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
						"x-switchbord-session-token": "wws_test_token_1234567890",
					},
					body: JSON.stringify({
						sessionId: "11111111-1111-4111-8111-111111111111",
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

	it("rejects message session tokens outside headers", async () => {
		vi.mocked(db.appendWebsiteWidgetVisitorMessageForWorkspace).mockClear();
		vi.mocked(db.listWebsiteWidgetMessagesForWorkspace).mockClear();
		const postResponse = await postWidgetMessage(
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
					}),
				},
			),
			params,
		);
		const getResponse = await getWidgetMessages(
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

		expect(postResponse.status).toBe(400);
		expect(await postResponse.json()).toEqual({ error: "session_required" });
		expect(getResponse.status).toBe(400);
		expect(await getResponse.json()).toEqual({ error: "session_required" });
		expect(
			db.appendWebsiteWidgetVisitorMessageForWorkspace,
		).not.toHaveBeenCalled();
		expect(db.listWebsiteWidgetMessagesForWorkspace).not.toHaveBeenCalled();
	});

	it("lists visitor transcript messages with the opaque session token", async () => {
		const response = await getWidgetMessages(
			request(
				"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages?sessionId=11111111-1111-4111-8111-111111111111",
				{
					headers: {
						"x-switchbord-workspace-id": "ws-1",
						origin: "https://switchbord.ai",
						"x-switchbord-session-token": "wws_test_token_1234567890",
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

	it("reads an identity-required session once and hands it to the transcript and append calls", async () => {
		vi.mocked(db.getWebsiteWidgetChannelBySlugForWorkspace).mockResolvedValue({
			...widget,
			websiteWidget: { ...widget.websiteWidget, identityRequired: true },
		});
		const verifiedSession = {
			id: "11111111-1111-4111-8111-111111111111",
			workspace_id: "ws-1",
			channel_id: "channel-widget-1",
			visitor_id: "visitor-row-verified",
			conversation_id: "conversation-verified",
			contact_id: "contact-verified",
			identity_state: "verified" as const,
		};
		const readSession = vi.mocked(
			db.readWebsiteWidgetSessionByTokenForWorkspace,
		);
		readSession.mockClear();
		readSession
			.mockResolvedValueOnce(verifiedSession as never)
			.mockResolvedValueOnce(verifiedSession as never)
			.mockResolvedValueOnce({
				...verifiedSession,
				identity_state: "anonymous",
			} as never);
		vi.mocked(db.listWebsiteWidgetMessagesForWorkspace).mockClear();
		vi.mocked(db.appendWebsiteWidgetVisitorMessageForWorkspace).mockClear();
		const headers = {
			"x-switchbord-workspace-id": "ws-1",
			origin: "https://switchbord.ai",
			"x-switchbord-session-token": "wws_test_token_1234567890",
		};
		const messagesUrl =
			"https://api.switchbord.ai/api/v1/widgets/switchbord-support/messages";

		const getResponse = await getWidgetMessages(
			request(`${messagesUrl}?sessionId=${verifiedSession.id}`, { headers }),
			params,
		);
		const postResponse = await postWidgetMessage(
			request(messagesUrl, {
				method: "POST",
				headers,
				body: JSON.stringify({
					sessionId: verifiedSession.id,
					text: "Hello",
					clientMessageId: "client-1",
				}),
			}),
			params,
		);

		expect(getResponse.status).toBe(200);
		expect(await getResponse.json()).toEqual({
			data: [
				{
					id: "message-1",
					clientMessageId: "client-1",
					direction: "inbound",
					text: "Hello",
					status: "accepted",
					authorLabel: null,
					createdAt: "2026-05-05T23:31:00.000Z",
				},
			],
			pagination: { limit: 50 },
		});
		expect(postResponse.status).toBe(201);
		expect(
			((await postResponse.json()) as { data: { id: string } }).data.id,
		).toBe("message-1");
		// One session read per request: the identity check's read is reused.
		expect(readSession).toHaveBeenCalledTimes(2);
		expect(readSession).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			channelId: "channel-widget-1",
			sessionId: verifiedSession.id,
			sessionToken: "wws_test_token_1234567890",
		});
		expect(db.listWebsiteWidgetMessagesForWorkspace).toHaveBeenCalledWith(
			expect.objectContaining({
				sessionId: verifiedSession.id,
				sessionToken: "wws_test_token_1234567890",
				session: verifiedSession,
			}),
		);
		expect(
			db.appendWebsiteWidgetVisitorMessageForWorkspace,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				sessionId: verifiedSession.id,
				sessionToken: "wws_test_token_1234567890",
				text: "Hello",
				session: verifiedSession,
			}),
		);

		// An unverified session is still refused before any transcript read.
		vi.mocked(db.listWebsiteWidgetMessagesForWorkspace).mockClear();
		const refused = await getWidgetMessages(
			request(`${messagesUrl}?sessionId=${verifiedSession.id}`, { headers }),
			params,
		);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toEqual({ error: "identity_required" });
		expect(db.listWebsiteWidgetMessagesForWorkspace).not.toHaveBeenCalled();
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
		expect(script).toContain("setVisitor");
		expect(script).toContain("setAttributes");
		expect(script).toContain("login");
		expect(script).toContain("logout");
		expect(script).toContain("postMessage");
		expect(script).toContain("event.data.type==='unread'");
		expect(script).toContain("background:#ef4444");
		expect(script).toContain("send('read')");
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
		expect(html).toContain("apiBase+'/identity'");
		expect(html).toContain("x-switchbord-session-token");
		expect(html).not.toContain("sessionToken='+encodeURIComponent");
		expect(html).not.toContain("setInterval(loadMessages");
		expect(html).toContain("state.open?3000:10000");
		expect(html).toContain("document.visibilityState==='hidden'");
		expect(html).toContain("visibilitychange");
		expect(html).toContain("post('unread',{count:state.unread})");
		expect(html).toContain("event.key==='Enter'&&!event.shiftKey");
		expect(html).toContain("message.authorLabel");
		expect(html).toContain('var embedOrigin="https://switchbord.ai"');
		expect(html).toContain(
			"var targetOrigin=embedOrigin||(directChat?window.location.origin:'')",
		);
		expect(html).toContain(
			"parent.postMessage({source:'switchbord-widget-frame',type:type,payload:payload||{}},targetOrigin)",
		);
		expect(html).not.toMatch(/parent\.postMessage\([\s\S]*?,\s*['"]\*['"]\)/);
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
