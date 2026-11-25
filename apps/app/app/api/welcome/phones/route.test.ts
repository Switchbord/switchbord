import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const resolveWabaManagementAccessTokenMock = vi.hoisted(() => vi.fn());
const updateChannelSettingsMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const autoRegisterChannelMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/meta-phone-registration", () => ({
	autoRegisterChannel: autoRegisterChannelMock,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireSettingsAccessMock,
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	resolveWabaManagementAccessToken: resolveWabaManagementAccessTokenMock,
	updateChannelSettings: updateChannelSettingsMock,
	createAdminClient: createAdminClientMock,
}));

vi.mock("@repo/whatsapp", () => ({
	resolveProviderApiVersion: () => "v25.0",
}));

import { GET, POST } from "./route";

const saveRequest = () =>
	new Request("http://localhost/api/welcome/phones", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			wabaId: "2000000000000001",
			phoneNumberId: "1000000000000001",
			displayPhoneNumber: "+1 555 010 0000",
			verifiedName: "Example",
		}),
	});

describe("GET /api/welcome/phones", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		resolveWabaManagementAccessTokenMock.mockReset();
		updateChannelSettingsMock.mockReset();
		createAdminClientMock.mockReset();
		delete process.env.SWITCHBORD_DEMO_MODE;
		delete process.env.DEFAULT_CHANNEL_WABA_ID;
	});

	it("returns a canned phone list in demo mode", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		process.env.SWITCHBORD_DEMO_MODE = "1";
		const response = await GET(
			new Request("http://localhost/api/welcome/phones"),
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			wabaId: string;
			phones: { id: string }[];
		};
		expect(body.wabaId).toBe("demo-waba");
		expect(body.phones).toHaveLength(1);
	});

	it("returns 401 when unauthenticated", async () => {
		requireSettingsAccessMock.mockRejectedValue(new Error("unauthenticated"));
		const response = await GET(
			new Request("http://localhost/api/welcome/phones"),
		);
		expect(response.status).toBe(401);
	});

	it("returns 400 when no access token is stored", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		resolveWabaManagementAccessTokenMock.mockResolvedValue(undefined);
		const response = await GET(
			new Request("http://localhost/api/welcome/phones"),
		);
		expect(response.status).toBe(400);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("meta_access_token_missing");
	});
});

describe("POST /api/welcome/phones", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		updateChannelSettingsMock.mockReset();
		createAdminClientMock.mockReset();
		createAdminClientMock.mockReturnValue({
			from: () => ({
				insert: async () => ({ error: null }),
			}),
		});
		autoRegisterChannelMock.mockReset();
		autoRegisterChannelMock.mockResolvedValue({
			status: "skipped",
			reason: "not_registrable",
		});
		captureExceptionMock.mockReset();
	});

	it("returns 400 when required fields are missing", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		const response = await POST(
			new Request("http://localhost/api/welcome/phones", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			}),
		);
		expect(response.status).toBe(400);
	});

	it("writes the channel update when input is valid", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		updateChannelSettingsMock.mockResolvedValue({ ok: true });
		const response = await POST(
			new Request("http://localhost/api/welcome/phones", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					wabaId: "waba-1",
					phoneNumberId: "phone-1",
					displayPhoneNumber: "+1 555",
					verifiedName: "Acme",
				}),
			}),
		);
		expect(response.status).toBe(200);
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
			}),
		);
	});

	it("auto-registers the saved channel and returns the outcome", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { id: "channel-1", phoneNumberId: "1000000000000001" },
		});
		autoRegisterChannelMock.mockResolvedValue({
			status: "registered",
			meta: { status: "CONNECTED", platformType: "CLOUD_API" },
		});

		const response = await POST(saveRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			overview: {
				channel: { id: "channel-1", phoneNumberId: "1000000000000001" },
			},
			registration: {
				status: "registered",
				meta: { status: "CONNECTED", platformType: "CLOUD_API" },
			},
		});
		expect(autoRegisterChannelMock).toHaveBeenCalledTimes(1);
		expect(autoRegisterChannelMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "u-1",
			channelId: "channel-1",
			expectedTarget: '"1000000000000001:2000000000000001"',
			source: "wizard",
		});
	});

	it("keeps the 200 when registration fails at Meta", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { id: "channel-1" },
		});
		autoRegisterChannelMock.mockResolvedValue({
			status: "failed",
			error: "pin_mismatch",
			metaCode: 133005,
		});

		const response = await POST(saveRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			overview: { channel: { id: "channel-1" } },
			registration: { status: "failed", error: "pin_mismatch" },
		});
	});

	it("keeps the 200 when the registration helper throws", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { id: "channel-1" },
		});
		autoRegisterChannelMock.mockRejectedValue(new Error("boom"));

		const response = await POST(saveRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			registration: { status: "failed", error: "registration_action_failed" },
		});
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);
	});

	it("does not try to register when the save itself fails", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		updateChannelSettingsMock.mockRejectedValue(
			new Error("channel_write_failed"),
		);

		const response = await POST(saveRequest());

		expect(response.status).toBe(400);
		expect(autoRegisterChannelMock).not.toHaveBeenCalled();
	});
});

describe("GET /api/welcome/phones registration fields", () => {
	const fetchMock = vi.fn();

	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		resolveWabaManagementAccessTokenMock.mockReset();
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
		delete process.env.SWITCHBORD_DEMO_MODE;
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		resolveWabaManagementAccessTokenMock.mockResolvedValue(
			"WIZARD_TOKEN_never_leaks",
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("requests and returns status, platformType, nameStatus and isOnBizApp", async () => {
		fetchMock.mockResolvedValue(
			new Response(
				JSON.stringify({
					data: [
						{
							id: "1000000000000001",
							display_phone_number: "+1 555-010-0000",
							verified_name: "Example Support",
							quality_rating: "GREEN",
							code_verification_status: "VERIFIED",
							status: "PENDING",
							platform_type: "NOT_APPLICABLE",
							name_status: "APPROVED",
							is_on_biz_app: false,
						},
						{ id: "1000000000000002" },
					],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const response = await GET(
			new Request(
				"http://localhost/api/welcome/phones?wabaId=2000000000000001",
			),
		);

		expect(response.status).toBe(200);
		const raw = await response.text();
		expect(JSON.parse(raw)).toEqual({
			wabaId: "2000000000000001",
			phones: [
				{
					id: "1000000000000001",
					displayPhoneNumber: "+1 555-010-0000",
					verifiedName: "Example Support",
					qualityRating: "GREEN",
					codeVerificationStatus: "VERIFIED",
					status: "PENDING",
					platformType: "NOT_APPLICABLE",
					nameStatus: "APPROVED",
					isOnBizApp: false,
				},
				{
					id: "1000000000000002",
					displayPhoneNumber: "",
					verifiedName: "",
					qualityRating: "UNKNOWN",
					codeVerificationStatus: "UNKNOWN",
					status: null,
					platformType: null,
					nameStatus: null,
					isOnBizApp: null,
				},
			],
		});
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		const fields = new URL(url).searchParams.get("fields")?.split(",");
		expect(fields).toEqual(
			expect.arrayContaining([
				"status",
				"platform_type",
				"name_status",
				"is_on_biz_app",
				"code_verification_status",
			]),
		);
		expect(url).not.toContain("WIZARD_TOKEN_never_leaks");
		expect((init.headers as Record<string, string>).Authorization).toBe(
			"Bearer WIZARD_TOKEN_never_leaks",
		);
		expect(raw).not.toContain("WIZARD_TOKEN_never_leaks");
	});

	it("keeps the error code but omits raw provider text when Meta fails", async () => {
		fetchMock.mockResolvedValue(
			new Response("WIZARD_TOKEN_never_leaks", { status: 500 }),
		);
		const response = await GET(
			new Request(
				"http://localhost/api/welcome/phones?wabaId=2000000000000001",
			),
		);
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({
			error: "meta_phone_list_failed",
		});
	});
});
