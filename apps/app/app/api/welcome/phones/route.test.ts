import { resolveProviderApiVersion } from "@repo/whatsapp";
import { appSecretProof } from "@repo/whatsapp/onboarding";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const resolvePhoneDiscoveryCredentialsMock = vi.hoisted(() => vi.fn());
const updateChannelSettingsMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const autoRegisterChannelMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());
const signedReadMock = vi.hoisted(() => vi.fn());
const verifyChannelIdentityChangeMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/meta-phone-ownership", () => ({
	verifyChannelIdentityChange: verifyChannelIdentityChangeMock,
}));

vi.mock("./signed-graph-read", async (importOriginal) => ({
	...(await importOriginal<typeof import("./signed-graph-read")>()),
	signedGraphRead: signedReadMock,
}));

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
	resolvePhoneDiscoveryCredentials: resolvePhoneDiscoveryCredentialsMock,
	updateChannelSettings: updateChannelSettingsMock,
	createAdminClient: createAdminClientMock,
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
		resolvePhoneDiscoveryCredentialsMock.mockReset();
		updateChannelSettingsMock.mockReset();
		createAdminClientMock.mockReset();
		delete process.env.SWITCHBORD_DEMO_MODE;
		delete process.env.DEFAULT_CHANNEL_WABA_ID;
	});

	it("identity view requires an explicit WABA, never falling back to the default", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		const res = await GET(
			new Request("http://localhost/api/welcome/phones?view=identity"),
		);
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "invalid_waba_id" });
		expect(resolvePhoneDiscoveryCredentialsMock).not.toHaveBeenCalled();
	});

	it("identity view reads only the minimal account edge and never writes", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		resolvePhoneDiscoveryCredentialsMock.mockResolvedValue({
			accessToken: "synthetic",
		});
		const fetchMock = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () =>
				Response.json({
					data: [
						{
							id: "222",
							display_phone_number: "+1 202 555 0111",
							verified_name: "not for identity view",
						},
					],
				}),
			);
		try {
			const res = await GET(
				new Request(
					"http://localhost/api/welcome/phones?wabaId=111&view=identity",
				),
			);
			expect(res.status).toBe(200);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const url = new URL(String(fetchMock.mock.calls[0][0]));
			expect(url.origin).toBe("https://graph.facebook.com");
			expect(url.pathname).toBe(
				`/${resolveProviderApiVersion()}/111/phone_numbers`,
			);
			expect(url.searchParams.get("fields")).toBe("id,display_phone_number");
			expect(await res.json()).toEqual({
				wabaId: "111",
				phones: [{ id: "222", displayPhoneNumber: "+1 202 555 0111" }],
			});
			expect(updateChannelSettingsMock).not.toHaveBeenCalled();
			expect(autoRegisterChannelMock).not.toHaveBeenCalled();
		} finally {
			fetchMock.mockRestore();
		}
	});

	it.each([
		{ label: "partial HTTP response", status: 206, extra: {} },
		{
			label: "malformed cursors",
			status: 200,
			extra: { paging: { cursors: 7 } },
		},
		{ label: "null paging", status: 200, extra: { paging: null } },
		{
			label: "invalid terminal cursor",
			status: 200,
			extra: { paging: { cursors: { after: 7 } } },
		},
		{
			label: "blank next URL",
			status: 200,
			extra: { paging: { next: " ", cursors: { after: "1" } } },
		},
		{ label: "unexpected error marker", status: 200, extra: { error: null } },
	])("identity mode refuses $label before reporting membership or absence", async ({
		status,
		extra,
	}) => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		resolvePhoneDiscoveryCredentialsMock.mockResolvedValue({
			accessToken: "synthetic",
		});
		const fetchMock = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () =>
				Response.json(
					{
						data: [{ id: "222", display_phone_number: "+1 202 555 0111" }],
						...extra,
					},
					{ status },
				),
			);
		try {
			const res = await GET(
				new Request(
					"http://localhost/api/welcome/phones?wabaId=111&view=identity",
				),
			);
			expect(res.status).toBe(502);
			expect((await res.json()).error).toBe("meta_phone_list_incomplete");
			expect(fetchMock).toHaveBeenCalledOnce();
		} finally {
			fetchMock.mockRestore();
		}
	});

	it.each([
		"390000000000",
		"+1 202 555 0112",
	])("identity view forwards both bounded rows to the caller, including duplicate display %s", async (display) => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		resolvePhoneDiscoveryCredentialsMock.mockResolvedValue({
			accessToken: "synthetic",
		});
		const fetchMock = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				Response.json({
					data: [{ id: "222", display_phone_number: "+39 000 000 0000" }],
					paging: { next: "more", cursors: { after: "more" } },
				}),
			)
			.mockResolvedValueOnce(
				Response.json({
					data: [{ id: "222", display_phone_number: display }],
					paging: { cursors: { after: "terminal" } },
				}),
			);
		try {
			const res = await GET(
				new Request(
					"http://localhost/api/welcome/phones?wabaId=111&view=identity",
				),
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				wabaId: "111",
				phones: [
					{ id: "222", displayPhoneNumber: "+39 000 000 0000" },
					{ id: "222", displayPhoneNumber: display },
				],
			});
			expect(fetchMock).toHaveBeenCalledTimes(2);
		} finally {
			fetchMock.mockRestore();
		}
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
		resolvePhoneDiscoveryCredentialsMock.mockResolvedValue(undefined);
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
		verifyChannelIdentityChangeMock.mockReset();
		verifyChannelIdentityChangeMock.mockResolvedValue({ ok: true });
	});

	it("verifies the selected number with the workspace's own token before saving", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		const proof = {
			phoneNumberId: "1000000000000001",
			wabaId: "2000000000000001",
		};
		verifyChannelIdentityChangeMock.mockResolvedValue({
			ok: true,
			verifiedPhoneOwnership: proof,
		});
		updateChannelSettingsMock.mockResolvedValue({ channel: { id: "c-1" } });

		const response = await POST(saveRequest());

		expect(response.status).toBe(200);
		expect(verifyChannelIdentityChangeMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			current: { phoneNumberId: "", wabaId: "" },
			next: proof,
		});
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({ verifiedPhoneOwnership: proof }),
		);
	});

	it("saves nothing when the number is not in the workspace's WABA", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		verifyChannelIdentityChangeMock.mockResolvedValue({
			ok: false,
			status: 422,
			error: "phone_number_not_in_waba",
		});

		const response = await POST(saveRequest());

		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			error: "phone_number_not_in_waba",
		});
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
		expect(autoRegisterChannelMock).not.toHaveBeenCalled();
	});

	it("returns 409 when another workspace owns the number's routing", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		updateChannelSettingsMock.mockRejectedValue(
			new Error("phone_number_claimed"),
		);

		const response = await POST(saveRequest());

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "phone_number_claimed" });
		expect(autoRegisterChannelMock).not.toHaveBeenCalled();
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

describe("GET /api/welcome/phones discovery", () => {
	const fetchMock = vi.fn();
	const wabaId = "2000000000000001";
	const firstId = "1000000000000001";
	const secondId = "1000000000000002";
	const secret = "WIZARD_TOKEN_never_leaks";
	const listRequest = () =>
		new Request(`http://localhost/api/welcome/phones?wabaId=${wabaId}`);

	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		resolvePhoneDiscoveryCredentialsMock.mockReset();
		captureExceptionMock.mockClear();
		autoRegisterChannelMock.mockClear();
		updateChannelSettingsMock.mockClear();
		createAdminClientMock.mockReturnValue({});
		fetchMock.mockReset();
		signedReadMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
		vi.stubEnv("SWITCHBORD_DEMO_MODE", undefined);
		vi.stubEnv("DEFAULT_CHANNEL_WABA_ID", undefined);
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		resolvePhoneDiscoveryCredentialsMock.mockResolvedValue({
			accessToken: secret,
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("does not resolve credentials or call Graph for a forbidden session or invalid WABA ID", async () => {
		requireSettingsAccessMock.mockRejectedValueOnce(new Error("forbidden"));
		expect((await GET(listRequest())).status).toBe(403);
		const invalid = await GET(
			new Request("http://localhost/api/welcome/phones?wabaId=.."),
		);
		expect(invalid.status).toBe(400);
		expect(await invalid.json()).toEqual({ error: "invalid_waba_id" });
		expect(resolvePhoneDiscoveryCredentialsMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		"picker",
		"identity",
	])("signs every %s page for the resolved default credential", async (mode) => {
		const appSecret = "synthetic workspace signer";
		resolvePhoneDiscoveryCredentialsMock.mockResolvedValue({
			accessToken: secret,
			appSecret,
		});
		const proof = appSecretProof(secret, appSecret);
		// The synthetic provider enforces proof on discovery, paging and optional status.
		const seen: string[] = [];
		signedReadMock.mockImplementation(
			async (url: URL, authorization: string) => {
				seen.push(url.pathname);
				if (url.searchParams.get("appsecret_proof") !== proof)
					return Response.json(
						{
							error: {
								code: 100,
								message:
									"API calls from the server require an appsecret_proof argument",
							},
						},
						{ status: 400 },
					);
				expect(url.origin).toBe("https://graph.facebook.com");
				expect(url.href.includes(secret)).toBe(false);
				expect(authorization === `Bearer ${secret}`).toBe(true);
				if (url.pathname.endsWith("/me/businesses"))
					return Response.json({ data: [{ id: "300" }] });
				if (url.pathname.endsWith("/owned_whatsapp_business_accounts"))
					return Response.json({ data: [{ id: wabaId }] });
				if (!url.pathname.endsWith("/phone_numbers"))
					return Response.json({ id: firstId, status: "CONNECTED" });
				if (!url.searchParams.has("after"))
					return page([firstId], "A&appsecret_proof=wrong");
				expect(url.searchParams.get("after")).toBe("A&appsecret_proof=wrong");
				return Response.json({ data: [] });
			},
		);
		const res = await GET(
			new Request(
				`http://localhost/api/welcome/phones${mode === "identity" ? `?wabaId=${wabaId}&view=identity` : ""}`,
			),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			wabaId,
			phones: [
				{ id: firstId, ...(mode === "picker" ? { status: "CONNECTED" } : {}) },
			],
		});
		const version = resolveProviderApiVersion();
		const phonesPath = `/${version}/${wabaId}/phone_numbers`;
		expect(seen).toEqual(
			mode === "identity"
				? [phonesPath, phonesPath]
				: [
						`/${version}/me/businesses`,
						`/${version}/300/owned_whatsapp_business_accounts`,
						phonesPath,
						phonesPath,
						`/${version}/${firstId}`,
					],
		);
	});

	it.each([
		["API calls from the server require an appsecret_proof argument", false],
		["Invalid appsecret_proof provided in the API argument", true],
	] as const)("maps explicit proof rejection without leaking detail or downgrading: %s", async (message, signed) => {
		const appSecret = "synthetic workspace signer";
		resolvePhoneDiscoveryCredentialsMock.mockResolvedValue({
			accessToken: secret,
			appSecret: signed ? appSecret : undefined,
		});
		// A later rejection must not become a partial list or a generic WABA error.
		const transport = signed ? signedReadMock : fetchMock;
		transport.mockResolvedValueOnce(page([firstId], "next"));
		transport.mockResolvedValue(
			Response.json(
				{ error: { code: 100, message: `${message}. Private fixture text.` } },
				{ status: 400 },
			),
		);
		const res = await GET(listRequest());
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			error: "meta_phone_app_proof",
			diagnostics: { httpStatus: 400, metaCode: 100 },
		});
		expect(transport.mock.calls.length).toBe(2);
		expect((signed ? fetchMock : signedReadMock).mock.calls.length).toBe(0);
		for (const [url] of transport.mock.calls)
			expect(new URL(url).searchParams.has("appsecret_proof")).toBe(signed);
		expect(JSON.stringify(captureExceptionMock.mock.calls)).not.toMatch(
			/synthetic|Private fixture|graph\.facebook|appsecret_proof|WIZARD_TOKEN/,
		);
	});

	it("preserves WABA discovery without switching credentials", async () => {
		const businessId = "3000000000000001";
		fetchMock.mockResolvedValueOnce(
			Response.json({ data: [{ id: businessId }] }),
		);
		fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: wabaId }] }));
		fetchMock.mockResolvedValueOnce(Response.json({ data: [] }));
		const res = await GET(new Request("http://localhost/api/welcome/phones"));
		expect(await res.json()).toEqual({ wabaId, phones: [] });
		expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
			`/${resolveProviderApiVersion()}/me/businesses`,
			`/${resolveProviderApiVersion()}/${businessId}/owned_whatsapp_business_accounts`,
			`/${resolveProviderApiVersion()}/${wabaId}/phone_numbers`,
		]);
		expect(
			resolvePhoneDiscoveryCredentialsMock,
		).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
			workspaceId: "ws-1",
			wabaId: undefined,
		});
	});

	const next = "https://example.invalid/not-a-graph-edge?ignored=1";
	const page = (ids: string[], after: unknown) =>
		Response.json({
			data: ids.map((id) => ({ id })),
			paging: { next, cursors: { after } },
		});

	it("uses only the escaped cursor on the original edge and keeps both pages when optional status times out", async () => {
		vi.useFakeTimers();
		try {
			const cursor = "a+/=&fields=other#fragment";
			fetchMock
				.mockResolvedValueOnce(page([firstId], cursor))
				.mockResolvedValueOnce(
					Response.json({
						data: [{ id: firstId }, { id: secondId }],
						paging: { cursors: { after: "terminal" } },
					}),
				)
				.mockResolvedValueOnce(
					Response.json({ id: firstId, status: "CONNECTED" }),
				)
				.mockImplementation(() => new Promise(() => {}));
			const pending = GET(listRequest());
			await vi.advanceTimersByTimeAsync(0);
			const urls = fetchMock.mock.calls.map(([url]) => new URL(url));
			expect(urls.map((url) => url.pathname)).toEqual(
				[
					`${wabaId}/phone_numbers`,
					`${wabaId}/phone_numbers`,
					firstId,
					secondId,
				].map((p) => `/${resolveProviderApiVersion()}/${p}`),
			);
			const expected = new URL(urls[0]);
			expected.searchParams.set("after", cursor);
			expect(urls[1].href).toBe(expected.href);
			for (const [url, init] of fetchMock.mock.calls) {
				expect(new URL(url).origin).toBe("https://graph.facebook.com");
				expect(init.redirect).toBe("error");
				expect(new Headers(init.headers).get("authorization")).toBe(
					`Bearer ${secret}`,
				);
			}
			expect(fetchMock.mock.calls[0][1].signal).toBe(
				fetchMock.mock.calls[1][1].signal,
			);
			await vi.advanceTimersByTimeAsync(2_000);
			const res = await pending;
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({
				phones: [
					{ id: firstId, status: "CONNECTED" },
					{ id: secondId, status: null },
				],
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		undefined,
		"",
		" ",
		123,
		"a".repeat(2049),
	])("rejects an unusable continuation without echoing it", async (after) => {
		fetchMock.mockResolvedValueOnce(page([], after));
		const res = await GET(listRequest());
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			error: "meta_phone_list_incomplete",
			diagnostics: { httpStatus: 200 },
		});
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it.each([
		null,
		{ cursors: 7 },
		{ cursors: { after: [] } },
	])("ordinary picker ignores unused terminal cursor metadata (%j)", async (paging) => {
		fetchMock.mockResolvedValueOnce(Response.json({ data: [], paging }));
		const res = await GET(listRequest());
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ wabaId, phones: [] });
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it("rejects a repeated cursor without returning a partial list", async () => {
		fetchMock.mockImplementation(() => page([firstId], "same"));
		const res = await GET(listRequest());
		expect(res.status).toBe(502);
		expect(await res.json()).toMatchObject({
			error: "meta_phone_list_incomplete",
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("bounds advancing pages and counts rows before deduplication", async () => {
		let count = 0;
		fetchMock.mockImplementation(() =>
			++count <= 16 ? page([], String(count)) : Response.json({ data: [] }),
		);
		const pages = await GET(listRequest());
		expect(await pages.json()).toMatchObject({
			error: "meta_phone_list_incomplete",
		});
		expect(count).toBeLessThanOrEqual(16);
		fetchMock.mockReset().mockResolvedValueOnce(
			Response.json({
				data: Array.from({ length: 1001 }, () => ({ id: firstId })),
			}),
		);
		const rows = await GET(listRequest());
		expect(await rows.json()).toMatchObject({
			error: "meta_phone_list_incomplete",
		});
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it("reports a failed second page as incomplete with numeric diagnostics only", async () => {
		fetchMock
			.mockResolvedValueOnce(page([firstId], "continue"))
			.mockResolvedValueOnce(
				Response.json(
					{
						error: {
							code: 100,
							error_subcode: 33,
							message: secret,
							fbtrace_id: next,
						},
					},
					{ status: 400 },
				),
			);
		const res = await GET(listRequest());
		expect(res.status).toBe(502);
		expect(await res.json()).toEqual({
			error: "meta_phone_list_incomplete",
			diagnostics: { httpStatus: 400, metaCode: 100, metaSubcode: 33 },
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("reports a stalled continuation at the original required deadline without using its late body", async () => {
		vi.useFakeTimers();
		try {
			let release!: (body: unknown) => void;
			const stalled = new Response();
			vi.spyOn(stalled, "json").mockImplementation(
				() =>
					new Promise((resolve) => {
						release = resolve;
					}),
			);
			fetchMock
				.mockImplementationOnce(
					() =>
						new Promise((resolve) =>
							setTimeout(() => resolve(page([firstId], "continue")), 9_000),
						),
				)
				.mockResolvedValueOnce(stalled);
			const pending = GET(listRequest());
			await vi.advanceTimersByTimeAsync(9_999);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
			const response = await pending;
			expect(response.status).toBe(502);
			expect(await response.json()).toEqual({
				error: "meta_phone_list_incomplete",
				diagnostics: { httpStatus: 200 },
			});
			release({
				data: [{ id: secondId }],
				paging: { next, cursors: { after: "late" } },
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(fetchMock).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not build a phone edge for a malformed configured account", async () => {
		vi.stubEnv("DEFAULT_CHANNEL_WABA_ID", "..");
		const res = await GET(new Request("http://localhost/api/welcome/phones"));
		expect(res.status).toBe(502);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("continues empty discovery pages before concluding no account was returned", async () => {
		for (const id of ["303", wabaId]) {
			fetchMock
				.mockResolvedValueOnce(page([], "continue"))
				.mockResolvedValueOnce(Response.json({ data: [{ id }] }));
		}
		fetchMock.mockResolvedValueOnce(Response.json({ data: [] }));
		const res = await GET(new Request("http://localhost/api/welcome/phones"));
		expect(await res.json()).toEqual({ wabaId, phones: [] });
	});

	it("bounds optional status reads without dropping members", async () => {
		const members = Array.from({ length: 12 }, (_, index) => ({
			id: String(1_000_000_000_000_000 + index),
		}));
		fetchMock.mockResolvedValueOnce(Response.json({ data: members }));
		// A successful response for the wrong phone must not describe any listed phone.
		fetchMock.mockImplementation(async () =>
			Response.json({
				id: "9",
				status: "CONNECTED",
				platform_type: "CLOUD_API",
			}),
		);
		const response = await GET(listRequest());
		expect(response.status).toBe(200);
		const { phones } = await response.json();
		expect(
			phones.map((phone: { id: string; status: string | null }) => [
				phone.id,
				phone.status,
			]),
		).toEqual(members.map(({ id }) => [id, null]));
		expect(fetchMock).toHaveBeenCalledTimes(9);
		expect(
			fetchMock.mock.calls.slice(1).map(([url]) => new URL(url).pathname),
		).toEqual(
			members
				.slice(0, 8)
				.map(({ id }) => `/${resolveProviderApiVersion()}/${id}`),
		);
	});

	it("lists basic WABA fields; separately reads status only for listed IDs, with unknown on failure", async () => {
		fetchMock.mockImplementation(async (input: string) => {
			const url = new URL(input);
			const fields = url.searchParams.get("fields")?.split(",");
			const path = url.pathname;
			const version = resolveProviderApiVersion();
			if (path === `/${version}/${wabaId}/phone_numbers`) {
				if (fields?.includes("is_on_biz_app")) {
					return Response.json({ error: { code: 100 } }, { status: 400 });
				}
				expect(fields).toEqual([
					"id",
					"display_phone_number",
					"verified_name",
					"quality_rating",
				]);
				return Response.json({
					data: [
						{
							id: firstId,
							display_phone_number: "+1 555-010-0000",
							verified_name: "Example Support",
							quality_rating: "GREEN",
						},
						{ id: secondId, status: "CONNECTED", platform_type: "CLOUD_API" },
					],
				});
			}
			if (path === `/${version}/${firstId}`) {
				expect(fields).toContain("is_on_biz_app");
				return Response.json({
					id: firstId,
					status: "PENDING",
					platform_type: "NOT_APPLICABLE",
					name_status: "APPROVED",
					code_verification_status: "VERIFIED",
					is_on_biz_app: false,
				});
			}
			return Response.json(
				{ error: { code: 100, message: secret } },
				{ status: 400 },
			);
		});

		const response = await GET(listRequest());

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
					codeVerificationStatus: null,
					status: null,
					platformType: null,
					nameStatus: null,
					isOnBizApp: null,
				},
			],
		});
		expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
			`/${resolveProviderApiVersion()}/${wabaId}/phone_numbers`,
			`/${resolveProviderApiVersion()}/${firstId}`,
			`/${resolveProviderApiVersion()}/${secondId}`,
		]);
		for (const [url, init] of fetchMock.mock.calls as [string, RequestInit][]) {
			expect(url).not.toContain(secret);
			expect(new Headers(init.headers).get("Authorization")).toBe(
				`Bearer ${secret}`,
			);
			expect(init.method ?? "GET").toBe("GET");
		}
		expect(
			resolvePhoneDiscoveryCredentialsMock,
		).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
			workspaceId: "ws-1",
			wabaId,
		});
		expect(raw).not.toContain(secret);
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
		expect(autoRegisterChannelMock).not.toHaveBeenCalled();
	});

	it.each([
		[400, 190, 463, "meta_phone_token_rejected"],
		[403, 200, 33, "meta_phone_access_denied"],
		[400, 100, 33, "meta_phone_waba_unavailable"],
		[400, 4, 2446079, "meta_phone_retry"],
		[503, 100, 33, "meta_phone_retry"],
	] as const)("maps HTTP %i / Graph %i without forwarding provider text or retrying", async (httpStatus, metaCode, metaSubcode, error) => {
		const privateText = `Unrelated WABA error, not a request for appsecret_proof. ${secret} +1 555-010-0000 PIN 123456 https://example.test/trace`;
		fetchMock.mockResolvedValue(
			Response.json(
				{
					error: {
						code: metaCode,
						error_subcode: metaSubcode,
						message: privateText,
						fbtrace_id: privateText,
					},
				},
				{ status: httpStatus },
			),
		);

		const response = await GET(listRequest());
		expect(response.status).toBe(502);
		const diagnostics = { httpStatus, metaCode, metaSubcode };
		expect(await response.json()).toEqual({ error, diagnostics });
		expect(captureExceptionMock).toHaveBeenCalledExactlyOnceWith(
			expect.any(Error),
			expect.objectContaining(diagnostics),
		);
		expect(JSON.stringify(captureExceptionMock.mock.calls)).not.toContain(
			privateText,
		);
		expect(String(captureExceptionMock.mock.calls[0][0])).not.toContain(
			privateText,
		);
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it("distinguishes an empty WABA from a malformed success or transport failure", async () => {
		fetchMock.mockResolvedValueOnce(Response.json({ data: [] }));
		fetchMock.mockResolvedValueOnce(Response.json({ unexpected: [] }));
		fetchMock.mockRejectedValueOnce(new Error(secret));

		expect(await (await GET(listRequest())).json()).toEqual({
			wabaId,
			phones: [],
		});
		const malformed = await GET(listRequest());
		expect(malformed.status).toBe(502);
		expect(await malformed.json()).toEqual({
			error: "meta_phone_list_failed",
			diagnostics: { httpStatus: 200 },
		});
		const transport = await GET(listRequest());
		expect(transport.status).toBe(502);
		expect(await transport.json()).toEqual({
			error: "meta_phone_retry",
			diagnostics: {},
		});
		expect(JSON.stringify(captureExceptionMock.mock.calls)).not.toContain(
			secret,
		);
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("drops diagnostics that are not bounded numeric fields", async () => {
		fetchMock.mockResolvedValue(
			Response.json(
				{
					error: {
						code: "190",
						error_subcode: 1e12,
						error_data: { details: secret },
					},
				},
				{ status: 400 },
			),
		);
		const response = await GET(listRequest());
		expect(await response.json()).toEqual({
			error: "meta_phone_list_failed",
			diagnostics: { httpStatus: 400 },
		});
	});
});
