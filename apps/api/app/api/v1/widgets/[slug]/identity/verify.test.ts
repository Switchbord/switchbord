import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWidgetIdentityToken } from "./verify";

const sign = (
	payload: Record<string, unknown>,
	secret = "widget-secret-123456",
) => {
	const header = Buffer.from(
		JSON.stringify({ alg: "HS256", typ: "JWT" }),
	).toString("base64url");
	const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
	const signature = createHmac("sha256", secret)
		.update(`${header}.${body}`)
		.digest("base64url");
	return `${header}.${body}.${signature}`;
};

const basePayload = {
	sub: "customer-123",
	aud: "switchbord-support",
	workspace_id: "ws-1",
	channel_id: "channel-1",
	iat: 1000,
	exp: 1600,
};

describe("verifyWidgetIdentityToken", () => {
	it("accepts a scoped HS256 token and maps signed profile fields", () => {
		const token = sign({
			...basePayload,
			email: "ada@example.com",
			phone: "+15551234567",
			name: "Ada Lovelace",
			locale: "en-GB",
			avatar_url: "https://example.com/ada.png",
			custom: { plan: "pro" },
			iss: "https://example.com",
		});

		expect(
			verifyWidgetIdentityToken({
				token,
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				issuer: "https://example.com",
				nowSeconds: 1200,
			}),
		).toEqual({
			externalId: "customer-123",
			email: "ada@example.com",
			phone: "+15551234567",
			name: "Ada Lovelace",
			locale: "en-GB",
			avatarUrl: "https://example.com/ada.png",
			customFields: { plan: "pro" },
		});
	});

	it("rejects tokens missing workspace or channel binding claims", () => {
		const { workspace_id: _workspaceId, ...withoutWorkspace } = basePayload;
		const { channel_id: _channelId, ...withoutChannel } = basePayload;

		expect(() =>
			verifyWidgetIdentityToken({
				token: sign(withoutWorkspace),
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				nowSeconds: 1200,
			}),
		).toThrow("identity_workspace_required");

		expect(() =>
			verifyWidgetIdentityToken({
				token: sign(withoutChannel),
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				nowSeconds: 1200,
			}),
		).toThrow("identity_channel_required");
	});

	it("rejects invalid signatures, expired tokens, and audience mismatches", () => {
		expect(() =>
			verifyWidgetIdentityToken({
				token: sign(basePayload, "wrong-secret-123456"),
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				nowSeconds: 1100,
			}),
		).toThrow("identity_signature_invalid");

		expect(() =>
			verifyWidgetIdentityToken({
				token: sign({ ...basePayload, exp: 1200 }),
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				nowSeconds: 1300,
			}),
		).toThrow("identity_token_expired");

		expect(() =>
			verifyWidgetIdentityToken({
				token: sign({ ...basePayload, aud: "other-widget" }),
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				nowSeconds: 1100,
			}),
		).toThrow("identity_audience_mismatch");
	});

	it("rejects alg none and overlong token lifetimes", () => {
		const header = Buffer.from(
			JSON.stringify({ alg: "none", typ: "JWT" }),
		).toString("base64url");
		const body = Buffer.from(JSON.stringify(basePayload)).toString("base64url");
		expect(() =>
			verifyWidgetIdentityToken({
				token: `${header}.${body}.`,
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				nowSeconds: 1001,
			}),
		).toThrow("identity_token_invalid");

		expect(() =>
			verifyWidgetIdentityToken({
				token: sign({ ...basePayload, exp: 3000 }),
				secret: "widget-secret-123456",
				slug: "switchbord-support",
				channelId: "channel-1",
				workspaceId: "ws-1",
				maxTtlSeconds: 900,
				nowSeconds: 1001,
			}),
		).toThrow("identity_token_ttl_exceeded");
	});
});
