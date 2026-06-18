import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
	appSecretProof,
	debugToken,
	exchangeEmbeddedSignupCode,
	getWabaDetails,
	listSubscribedApps,
	MetaOnboardingApiError,
	subscribeAppToWaba,
} from "./onboarding";

const jsonResponse = (body: unknown, init?: ResponseInit) =>
	new Response(JSON.stringify(body), {
		status: init?.status ?? 200,
		headers: { "Content-Type": "application/json" },
	});

const APP_ID = "1234567890";
const APP_SECRET = "app-secret";
const ACCESS_TOKEN = "business-token";
const PROOF = appSecretProof(ACCESS_TOKEN, APP_SECRET);

describe("appSecretProof", () => {
	it("is deterministic — same inputs produce the same hex", () => {
		const a = appSecretProof("access-token", "app-secret");
		const b = appSecretProof("access-token", "app-secret");
		expect(a).toBe(b);
	});

	it("matches a known HMAC-SHA256 hex vector", () => {
		expect(appSecretProof("access-token", "app-secret")).toBe(
			"dbf9c72b4c8f56924f8e07138f6d465c69cb5c9dbca908ce1403e993e1a5f799",
		);
		// Independently recomputed from node:crypto.
		expect(appSecretProof("access-token", "app-secret")).toBe(
			createHmac("sha256", "app-secret").update("access-token").digest("hex"),
		);
	});

	it("changes when the token or secret changes", () => {
		const base = appSecretProof("t", "s");
		expect(appSecretProof("t2", "s")).not.toBe(base);
		expect(appSecretProof("t", "s2")).not.toBe(base);
	});

	it("is hex of length 64", () => {
		expect(appSecretProof("t", "s")).toMatch(/^[0-9a-f]{64}$/);
	});
});

describe("exchangeEmbeddedSignupCode", () => {
	it("GETs /oauth/access_token with client_id, client_secret and code", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				access_token: "EAAG-business-token",
				token_type: "bearer",
				expires_in: 5183944,
			}),
		);

		const result = await exchangeEmbeddedSignupCode({
			code: "auth-code",
			appId: APP_ID,
			appSecret: APP_SECRET,
			apiVersion: "v99.0",
			fetchFn,
		});

		expect(result).toEqual({
			accessToken: "EAAG-business-token",
			tokenType: "bearer",
			expiresIn: 5183944,
		});

		const calledUrl = fetchFn.mock.calls[0]?.[0] as string;
		expect(calledUrl).toContain(
			"https://graph.facebook.com/v99.0/oauth/access_token?",
		);
		const url = new URL(calledUrl);
		expect(url.searchParams.get("client_id")).toBe(APP_ID);
		expect(url.searchParams.get("client_secret")).toBe(APP_SECRET);
		expect(url.searchParams.get("code")).toBe("auth-code");
		expect(fetchFn).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ method: "GET" }),
		);
	});

	it("throws if Meta omits the access token", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ token_type: "bearer" }));
		await expect(
			exchangeEmbeddedSignupCode({
				code: "c",
				appId: APP_ID,
				appSecret: APP_SECRET,
				fetchFn,
			}),
		).rejects.toBeInstanceOf(MetaOnboardingApiError);
	});

	it("surfaces a Meta error verbatim as MetaOnboardingApiError", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse(
				{
					error: {
						message: "Invalid verification code format.",
						code: 100,
						error_subcode: 36007,
						fbtrace_id: "Abc123Trace",
					},
				},
				{ status: 400 },
			),
		);

		const error = await exchangeEmbeddedSignupCode({
			code: "bad",
			appId: APP_ID,
			appSecret: APP_SECRET,
			fetchFn,
		}).catch((e) => e);

		expect(error).toBeInstanceOf(MetaOnboardingApiError);
		expect(error.message).toBe("Invalid verification code format.");
		expect(error.httpStatus).toBe(400);
		expect(error.code).toBe(100);
		expect(error.subcode).toBe(36007);
		expect(error.fbtraceId).toBe("Abc123Trace");
		// Never leak the secret/proof in the thrown error message.
		expect(error.message).not.toContain(APP_SECRET);
	});

	it("requires code/appId/appSecret", async () => {
		await expect(
			exchangeEmbeddedSignupCode({
				code: "",
				appId: APP_ID,
				appSecret: APP_SECRET,
			}),
		).rejects.toThrow("code_required");
	});
});

describe("debugToken", () => {
	it("GETs /debug_token with app access token and parses fields", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				data: {
					app_id: APP_ID,
					is_valid: true,
					scopes: [
						"whatsapp_business_management",
						"whatsapp_business_messaging",
					],
					granular_scopes: [
						{
							scope: "whatsapp_business_management",
							target_ids: ["111111111111111", "222222222222222"],
						},
						{
							scope: "whatsapp_business_messaging",
							target_ids: ["333333333333333"],
						},
					],
					expires_at: 1700000000,
					data_access_expires_at: 1710000000,
				},
			}),
		);

		const result = await debugToken({
			inputToken: "user-token",
			appId: APP_ID,
			appSecret: APP_SECRET,
			apiVersion: "v99.0",
			fetchFn,
		});

		const calledUrl = new URL(fetchFn.mock.calls[0]?.[0] as string);
		expect(calledUrl.pathname).toBe("/v99.0/debug_token");
		expect(calledUrl.searchParams.get("input_token")).toBe("user-token");
		expect(calledUrl.searchParams.get("access_token")).toBe(
			`${APP_ID}|${APP_SECRET}`,
		);

		expect(result.isValid).toBe(true);
		expect(result.appId).toBe(APP_ID);
		expect(result.scopes).toEqual([
			"whatsapp_business_management",
			"whatsapp_business_messaging",
		]);
		expect(result.expiresAt).toBe(1700000000);
		expect(result.dataAccessExpiresAt).toBe(1710000000);
		// granular_scopes whatsapp_business_management target_ids -> grantedWabaIds
		expect(result.grantedWabaIds).toEqual([
			"111111111111111",
			"222222222222222",
		]);
		expect(result.granularScopes).toEqual([
			{
				scope: "whatsapp_business_management",
				targetIds: ["111111111111111", "222222222222222"],
			},
			{
				scope: "whatsapp_business_messaging",
				targetIds: ["333333333333333"],
			},
		]);
	});

	it("returns empty grantedWabaIds when the management scope is missing", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				data: {
					app_id: APP_ID,
					is_valid: true,
					scopes: ["public_profile"],
					granular_scopes: [
						{
							scope: "whatsapp_business_messaging",
							target_ids: ["333333333333333"],
						},
					],
				},
			}),
		);

		const result = await debugToken({
			inputToken: "user-token",
			appId: APP_ID,
			appSecret: APP_SECRET,
			fetchFn,
		});

		expect(result.grantedWabaIds).toEqual([]);
		expect(result.isValid).toBe(true);
	});

	it("reports isValid=false for an invalid token", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({ data: { is_valid: false } }),
		);
		const result = await debugToken({
			inputToken: "user-token",
			appId: APP_ID,
			appSecret: APP_SECRET,
			fetchFn,
		});
		expect(result.isValid).toBe(false);
		expect(result.scopes).toEqual([]);
		expect(result.granularScopes).toEqual([]);
		expect(result.grantedWabaIds).toEqual([]);
	});

	it("surfaces a Meta error as MetaOnboardingApiError", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse(
				{
					error: {
						message: "Invalid OAuth access token.",
						code: 190,
						fbtrace_id: "TraceXYZ",
					},
				},
				{ status: 401 },
			),
		);
		const error = await debugToken({
			inputToken: "bad",
			appId: APP_ID,
			appSecret: APP_SECRET,
			fetchFn,
		}).catch((e) => e);
		expect(error).toBeInstanceOf(MetaOnboardingApiError);
		expect(error.code).toBe(190);
		expect(error.fbtraceId).toBe("TraceXYZ");
		expect(error.httpStatus).toBe(401);
	});
});

describe("getWabaDetails", () => {
	it("GETs the WABA with narrow fields and appsecret_proof", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				id: "987654321098765",
				name: "GB Viaggi",
				currency: "EUR",
				timezone_id: "1",
				message_template_namespace: "ns_abc",
			}),
		);

		const result = await getWabaDetails({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			apiVersion: "v99.0",
			fetchFn,
		});

		const calledUrl = new URL(fetchFn.mock.calls[0]?.[0] as string);
		expect(calledUrl.pathname).toBe("/v99.0/987654321098765");
		expect(calledUrl.searchParams.get("fields")).toBe(
			"id,name,currency,timezone_id,message_template_namespace,owner_business_info",
		);
		expect(calledUrl.searchParams.get("appsecret_proof")).toBe(PROOF);
		expect(fetchFn).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({
				method: "GET",
				headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
			}),
		);

		expect(result.id).toBe("987654321098765");
		expect(result.name).toBe("GB Viaggi");
		expect(result.currency).toBe("EUR");
	});

	it("surfaces a Meta error as MetaOnboardingApiError without leaking the proof", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse(
				{
					error: {
						message: "Unsupported get request.",
						code: 100,
						error_subcode: 33,
						fbtrace_id: "WabaTrace",
					},
				},
				{ status: 400 },
			),
		);
		const error = await getWabaDetails({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			fetchFn,
		}).catch((e) => e);
		expect(error).toBeInstanceOf(MetaOnboardingApiError);
		expect(error.code).toBe(100);
		expect(error.subcode).toBe(33);
		expect(error.message).not.toContain(PROOF);
		expect(error.message).not.toContain(ACCESS_TOKEN);
	});
});

describe("subscribeAppToWaba", () => {
	it("POSTs /subscribed_apps with appsecret_proof and an empty body by default", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ success: true }));

		const result = await subscribeAppToWaba({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			apiVersion: "v99.0",
			fetchFn,
		});

		const calledUrl = new URL(fetchFn.mock.calls[0]?.[0] as string);
		expect(calledUrl.pathname).toBe("/v99.0/987654321098765/subscribed_apps");
		expect(calledUrl.searchParams.get("appsecret_proof")).toBe(PROOF);

		const init = fetchFn.mock.calls[0]?.[1] as RequestInit;
		expect(init.method).toBe("POST");
		expect(JSON.parse(init.body as string)).toEqual({});
		expect(result).toEqual({ success: true });
	});

	it("includes override_callback_uri + verify_token when both are provided", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ success: true }));

		await subscribeAppToWaba({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			overrideCallbackUri: "https://api.example.com/webhooks/meta?w=ws_1",
			verifyToken: "verify-123",
			fetchFn,
		});

		const init = fetchFn.mock.calls[0]?.[1] as RequestInit;
		expect(JSON.parse(init.body as string)).toEqual({
			override_callback_uri: "https://api.example.com/webhooks/meta?w=ws_1",
			verify_token: "verify-123",
		});
	});

	it("omits override fields when only the callback uri is provided", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ success: true }));
		await subscribeAppToWaba({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			overrideCallbackUri: "https://api.example.com/webhooks/meta",
			fetchFn,
		});
		const init = fetchFn.mock.calls[0]?.[1] as RequestInit;
		expect(JSON.parse(init.body as string)).toEqual({});
	});

	it("surfaces a Meta error as MetaOnboardingApiError", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse(
				{
					error: {
						message: "Permissions error",
						code: 200,
						fbtrace_id: "SubTrace",
					},
				},
				{ status: 403 },
			),
		);
		const error = await subscribeAppToWaba({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			fetchFn,
		}).catch((e) => e);
		expect(error).toBeInstanceOf(MetaOnboardingApiError);
		expect(error.code).toBe(200);
		expect(error.httpStatus).toBe(403);
	});
});

describe("listSubscribedApps", () => {
	it("GETs /subscribed_apps with appsecret_proof and normalizes data", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				data: [
					{
						whatsapp_business_api_data: { id: APP_ID, name: "Switchbord" },
						override_callback_uri: "https://api.example.com/webhooks/meta",
					},
				],
				paging: { cursors: { before: "b", after: "a" } },
			}),
		);

		const result = await listSubscribedApps({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			apiVersion: "v99.0",
			fetchFn,
		});

		const calledUrl = new URL(fetchFn.mock.calls[0]?.[0] as string);
		expect(calledUrl.pathname).toBe("/v99.0/987654321098765/subscribed_apps");
		expect(calledUrl.searchParams.get("appsecret_proof")).toBe(PROOF);
		expect(fetchFn).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({
				method: "GET",
				headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
			}),
		);

		expect(result.data).toHaveLength(1);
		expect(result.data[0]?.override_callback_uri).toBe(
			"https://api.example.com/webhooks/meta",
		);
		expect(result.paging).toEqual({ cursors: { before: "b", after: "a" } });
	});

	it("returns an empty list when Meta returns no data array", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({}));
		const result = await listSubscribedApps({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			fetchFn,
		});
		expect(result.data).toEqual([]);
	});

	it("surfaces a Meta error as MetaOnboardingApiError", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse(
				{
					error: {
						message: "Invalid OAuth access token.",
						code: 190,
						fbtrace_id: "ListTrace",
					},
				},
				{ status: 401 },
			),
		);
		const error = await listSubscribedApps({
			wabaId: "987654321098765",
			accessToken: ACCESS_TOKEN,
			appSecret: APP_SECRET,
			fetchFn,
		}).catch((e) => e);
		expect(error).toBeInstanceOf(MetaOnboardingApiError);
		expect(error.code).toBe(190);
		expect(error.httpStatus).toBe(401);
	});
});
