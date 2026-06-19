import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const keysMock = vi.hoisted(() => vi.fn());
const exchangeEmbeddedSignupCodeMock = vi.hoisted(() => vi.fn());
const debugTokenMock = vi.hoisted(() => vi.fn());
const getWabaDetailsMock = vi.hoisted(() => vi.fn());
const listWabaPhoneNumbersMock = vi.hoisted(() => vi.fn());
const registerPhoneNumberForCloudApiMock = vi.hoisted(() => vi.fn());
const subscribeAppToWabaMock = vi.hoisted(() => vi.fn());
const storeWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const importMetaPhoneNumberForWorkspaceMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const listWhatsappProviderAccountsForWorkspaceMock = vi.hoisted(() => vi.fn());
const setProviderAccountCredentialKindMock = vi.hoisted(() => vi.fn());
const allocateWabaTokenSlotKindMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

// Error classes mirroring @repo/whatsapp shapes so `instanceof` checks pass.
// Hoisted so they are available inside the (hoisted) vi.mock factory below.
const { MetaOnboardingApiError, MetaPhoneNumberApiError } = vi.hoisted(() => {
	class MetaOnboardingApiError extends Error {
		httpStatus: number;
		constructor(message: string) {
			super(message);
			this.name = "MetaOnboardingApiError";
			this.httpStatus = 502;
		}
	}
	class MetaPhoneNumberApiError extends Error {
		httpStatus: number;
		constructor(message: string) {
			super(message);
			this.name = "MetaPhoneNumberApiError";
			this.httpStatus = 400;
		}
	}
	return { MetaOnboardingApiError, MetaPhoneNumberApiError };
});

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database/keys", () => ({
	keys: keysMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	storeWorkspaceSecret: storeWorkspaceSecretMock,
	importMetaPhoneNumberForWorkspace: importMetaPhoneNumberForWorkspaceMock,
	listWhatsappProviderAccountsForWorkspace:
		listWhatsappProviderAccountsForWorkspaceMock,
	setProviderAccountCredentialKind: setProviderAccountCredentialKindMock,
	allocateWabaTokenSlotKind: allocateWabaTokenSlotKindMock,
	WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND: "meta-access-token",
}));

vi.mock("@repo/whatsapp", () => ({
	listWabaPhoneNumbers: listWabaPhoneNumbersMock,
	registerPhoneNumberForCloudApi: registerPhoneNumberForCloudApiMock,
	MetaPhoneNumberApiError,
}));

vi.mock("@repo/whatsapp/onboarding", () => ({
	exchangeEmbeddedSignupCode: exchangeEmbeddedSignupCodeMock,
	debugToken: debugTokenMock,
	getWabaDetails: getWabaDetailsMock,
	subscribeAppToWaba: subscribeAppToWabaMock,
	MetaOnboardingApiError,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

import { POST } from "./route";

const BUSINESS_TOKEN = "SECRET_BUSINESS_TOKEN_should_never_leak";

const makeRequest = (body: unknown) =>
	new Request("http://localhost/api/onboarding/meta/exchange", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const validBody = (overrides: Record<string, unknown> = {}) => ({
	code: "auth-code",
	wabaId: "waba-1",
	phoneNumberId: "phone-1",
	path: "onboard",
	...overrides,
});

const wireHappyPath = () => {
	requireChannelConfigAccessMock.mockResolvedValue({
		workspaceId: "ws-1",
		userId: "u-1",
	});
	keysMock.mockReturnValue({
		META_APP_ID: "app-123",
		META_APP_SECRET: "app-secret",
	});
	exchangeEmbeddedSignupCodeMock.mockResolvedValue({
		accessToken: BUSINESS_TOKEN,
	});
	debugTokenMock.mockResolvedValue({
		isValid: true,
		scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
		granularScopes: [],
		grantedWabaIds: ["waba-1"],
	});
	getWabaDetailsMock.mockResolvedValue({ id: "waba-1", name: "Acme WABA" });
	listWabaPhoneNumbersMock.mockResolvedValue([
		{
			id: "phone-1",
			display_phone_number: "+1 555 010 0000",
			verified_name: "Acme Support",
		},
	]);
	registerPhoneNumberForCloudApiMock.mockResolvedValue({ success: true });
	subscribeAppToWabaMock.mockResolvedValue({ success: true });
	storeWorkspaceSecretMock.mockResolvedValue(undefined);
	importMetaPhoneNumberForWorkspaceMock.mockResolvedValue({
		channel: { id: "channel-1" },
		imported: true,
	});
	createAdminClientMock.mockReturnValue({
		from: () => ({ insert: async () => ({ error: null }) }),
	});
	// Default-WABA path: no existing provider accounts → token stored under
	// 'meta-access-token', no slot allocation, no credential-kind update.
	listWhatsappProviderAccountsForWorkspaceMock.mockResolvedValue([]);
	setProviderAccountCredentialKindMock.mockResolvedValue(undefined);
	allocateWabaTokenSlotKindMock.mockReturnValue("meta-access-token-2");
	// Deterministic-ish randomness is fine; we never assert on it.
};

describe("POST /api/onboarding/meta/exchange", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		delete process.env.NEXT_PUBLIC_API_URL;
	});

	it("(a) completes the onboard path and never leaks secrets", async () => {
		wireHappyPath();
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		const raw = await response.text();
		const body = JSON.parse(raw) as Record<string, unknown>;

		expect(body).toEqual({
			channelId: "channel-1",
			wabaId: "waba-1",
			phoneNumberId: "phone-1",
			displayName: "Acme Support",
			phoneRegistered: true,
			marketingMessagesEnabled: false,
		});

		// Leak guard: the raw JSON must not contain any secret material.
		expect(raw).not.toContain(BUSINESS_TOKEN);
		expect(raw.toLowerCase()).not.toContain("token");
		expect(raw).not.toContain("app-secret");
		// The 6-digit PIN that was stored must not be in the response.
		const storedPin = storeWorkspaceSecretMock.mock.calls.find(
			(c) => (c[0] as { kind: string }).kind === "meta-phone-pin",
		)?.[0] as { secret: string } | undefined;
		expect(storedPin?.secret).toMatch(/^\d{6}$/);
		expect(raw).not.toContain(storedPin?.secret ?? "__no_pin__");
	});

	it("(b) completes the migrate path", async () => {
		wireHappyPath();
		const response = await POST(
			makeRequest(
				validBody({ path: "migrate", includeMarketingMessages: true }),
			),
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body.phoneRegistered).toBe(true);
		expect(body.marketingMessagesEnabled).toBe(true);
		expect(body.channelId).toBe("channel-1");
	});

	it("(b2) stores an additional WABA under a slot kind and sets credential_secret_kind", async () => {
		wireHappyPath();
		// An existing default WABA already occupies 'meta-access-token'.
		listWhatsappProviderAccountsForWorkspaceMock.mockResolvedValue([
			{
				id: "pa-default",
				wabaId: "other-waba",
				credentialSecretKind: "meta-access-token",
				isDefault: true,
			},
		]);
		// After import, this WABA's provider account exists.
		importMetaPhoneNumberForWorkspaceMock.mockImplementation(async () => {
			listWhatsappProviderAccountsForWorkspaceMock.mockResolvedValue([
				{
					id: "pa-default",
					wabaId: "other-waba",
					credentialSecretKind: "meta-access-token",
					isDefault: true,
				},
				{
					id: "pa-2",
					wabaId: "waba-1",
					credentialSecretKind: "meta-access-token",
					isDefault: false,
				},
			]);
			return { channel: { id: "channel-2" }, imported: true };
		});

		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);

		// Token stored under the allocated slot kind, NOT 'meta-access-token'.
		const tokenStore = storeWorkspaceSecretMock.mock.calls.find(
			(c) =>
				(c[0] as { secret?: string }).secret ===
				"SECRET_BUSINESS_TOKEN_should_never_leak",
		)?.[0] as { kind: string } | undefined;
		expect(tokenStore?.kind).toBe("meta-access-token-2");
		// The default WABA's 'meta-access-token' was never overwritten.
		expect(
			storeWorkspaceSecretMock.mock.calls.some(
				(c) =>
					(c[0] as { kind: string }).kind === "meta-access-token" &&
					(c[0] as { secret?: string }).secret ===
						"SECRET_BUSINESS_TOKEN_should_never_leak",
			),
		).toBe(false);
		// The provider account was pointed at the slot kind.
		expect(setProviderAccountCredentialKindMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				providerAccountId: "pa-2",
				kind: "meta-access-token-2",
			}),
		);
	});

	it("(c) returns embedded_signup_disabled when META_APP_ID is unset", async () => {
		wireHappyPath();
		keysMock.mockReturnValue({ META_APP_SECRET: "app-secret" });
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(404);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("embedded_signup_disabled");
		expect(exchangeEmbeddedSignupCodeMock).not.toHaveBeenCalled();
	});

	it("(d) returns insufficient_scopes when a scope is missing", async () => {
		wireHappyPath();
		debugTokenMock.mockResolvedValue({
			isValid: true,
			scopes: ["whatsapp_business_management"],
			granularScopes: [],
			grantedWabaIds: ["waba-1"],
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: string; detail: string };
		expect(body.error).toBe("insufficient_scopes");
		expect(body.detail).toContain("whatsapp_business_messaging");
	});

	it("(e) returns waba_not_granted when wabaId is not in grantedWabaIds", async () => {
		wireHappyPath();
		debugTokenMock.mockResolvedValue({
			isValid: true,
			scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
			granularScopes: [],
			grantedWabaIds: ["other-waba"],
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("waba_not_granted");
		expect(getWabaDetailsMock).not.toHaveBeenCalled();
	});

	it("(f) returns phone_not_in_waba when the phone is missing from the WABA", async () => {
		wireHappyPath();
		listWabaPhoneNumbersMock.mockResolvedValue([
			{ id: "some-other-phone", verified_name: "Other" },
		]);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("phone_not_in_waba");
	});

	it("(g) tolerates register failure in migrate path (phoneRegistered:false, 200)", async () => {
		wireHappyPath();
		registerPhoneNumberForCloudApiMock.mockRejectedValue(
			new MetaPhoneNumberApiError("Phone number already registered"),
		);
		const response = await POST(makeRequest(validBody({ path: "migrate" })));
		expect(response.status).toBe(200);
		const body = (await response.json()) as { phoneRegistered: boolean };
		expect(body.phoneRegistered).toBe(false);
		// Subscription + import still happen.
		expect(subscribeAppToWabaMock).toHaveBeenCalled();
		expect(importMetaPhoneNumberForWorkspaceMock).toHaveBeenCalled();
	});

	it("(h) stores meta-access-token BEFORE calling importMetaPhoneNumberForWorkspace", async () => {
		wireHappyPath();
		const order: string[] = [];
		storeWorkspaceSecretMock.mockImplementation(
			async (input: { kind: string }) => {
				if (input.kind === "meta-access-token") {
					order.push("store-access-token");
				}
			},
		);
		importMetaPhoneNumberForWorkspaceMock.mockImplementation(async () => {
			order.push("import");
			return { channel: { id: "channel-1" }, imported: true };
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		expect(order).toEqual(["store-access-token", "import"]);
	});

	it("surfaces a 502 with sanitized detail on subscribe failure", async () => {
		wireHappyPath();
		subscribeAppToWabaMock.mockRejectedValue(
			new MetaOnboardingApiError("Meta subscribe rejected"),
		);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(502);
		const raw = await response.text();
		const body = JSON.parse(raw) as { error: string; detail: string };
		expect(body.error).toBe("subscribe_failed");
		expect(body.detail).toBe("Meta subscribe rejected");
		expect(raw).not.toContain(BUSINESS_TOKEN);
	});

	it("surfaces a 502 code_exchange_failed when the code exchange is rejected", async () => {
		wireHappyPath();
		exchangeEmbeddedSignupCodeMock.mockRejectedValue(
			new MetaOnboardingApiError("Invalid verification code"),
		);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(502);
		const raw = await response.text();
		const body = JSON.parse(raw) as { error: string; detail: string };
		expect(body.error).toBe("code_exchange_failed");
		expect(body.detail).toBe("Invalid verification code");
		expect(raw).not.toContain(BUSINESS_TOKEN);
		// No secrets were persisted because exchange failed first.
		expect(storeWorkspaceSecretMock).not.toHaveBeenCalled();
	});

	it("returns 401 when unauthenticated", async () => {
		keysMock.mockReturnValue({
			META_APP_ID: "app-123",
			META_APP_SECRET: "app-secret",
		});
		requireChannelConfigAccessMock.mockRejectedValue(
			new Error("unauthenticated"),
		);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(401);
	});

	it("returns 400 on an invalid body", async () => {
		const response = await POST(makeRequest({ code: "x" }));
		expect(response.status).toBe(400);
	});
});
