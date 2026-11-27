import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessForRequestMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const markWabaMmApiOnboardedMock = vi.hoisted(() => vi.fn());
const resolveWabaManagementAccessTokenMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest:
		resolveOperatorWorkspaceAccessForRequestMock,
}));
vi.mock("@repo/database", () => ({
	createAdminClient: () => ({}),
	getSettingsOverview: getSettingsOverviewMock,
	listChannels: vi.fn(),
	markWabaMmApiOnboarded: markWabaMmApiOnboardedMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
	resolveWabaManagementAccessToken: resolveWabaManagementAccessTokenMock,
}));
vi.mock("@repo/whatsapp", () => ({ resolveProviderApiVersion: () => "v25.0" }));
vi.mock("@repo/whatsapp/onboarding", () => ({
	appSecretProof: () => "proof-synthetic",
}));

import { POST } from "./route";

// Synthetic identifiers and secrets only.
const WS = "ws-mm-status";
const WABA = "2000000000000001";
const BUSINESS = "4000000000000001";
const APP = "3000000000000001";
const TOKEN = "TOKEN_should_never_leak_0001";

let wabaReply: { status?: number; body: unknown };
let signed = false;

let secondChannelSigned = true;
const overview = (tosSigned: boolean) => ({
	channel: { wabaId: WABA, mmApiTosSigned: tosSigned },
	channels: [
		{ wabaId: WABA, mmApiTosSigned: tosSigned },
		{ wabaId: WABA, mmApiTosSigned: secondChannelSigned },
	],
});

let fetchUrls: URL[] = [];
beforeEach(() => {
	signed = false;
	secondChannelSigned = true;
	fetchUrls = [];
	readWorkspaceSecretMock.mockResolvedValue(undefined);
	authMock.mockResolvedValue({
		userId: "user-1",
		user: {
			email: "operator@example.com",
			email_confirmed_at: "2026-01-01T00:00:00.000Z",
		},
	});
	resolveOperatorWorkspaceAccessForRequestMock.mockResolvedValue({
		status: "active",
		role: "owner",
		workspace: {
			id: WS,
			slug: "example",
			name: "Example",
			locale: "en",
			timezone: "UTC",
		},
		nextStep: "ok",
	});
	getSettingsOverviewMock.mockImplementation(async () => overview(signed));
	markWabaMmApiOnboardedMock.mockImplementation(async () => {
		signed = true;
		return 1;
	});
	resolveWabaManagementAccessTokenMock.mockResolvedValue(TOKEN);
	wabaReply = {
		body: {
			marketing_messages_onboarding_status: "ELIGIBLE",
			owner_business_info: {
				id: BUSINESS,
				name: "Example Business",
				marketing_messages_onboarding_status: { status: "NOT_STARTED" },
			},
		},
	};
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string) => {
			const url = new URL(input);
			fetchUrls.push(url);
			const reply = url.pathname.endsWith("/app")
				? { body: { id: APP, name: "Tenant App" } }
				: wabaReply;
			return new Response(JSON.stringify(reply.body), {
				status: reply.status ?? 200,
				headers: { "content-type": "application/json" },
			});
		}),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	markWabaMmApiOnboardedMock.mockReset();
});

const read = async (response: Response) => {
	const raw = await response.text();
	return { status: response.status, raw, body: JSON.parse(raw) };
};

describe("POST /api/settings/mm-api/status", () => {
	it("reports WABA and business status without activating while not onboarded", async () => {
		const res = await read(await POST());

		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			wabaId: WABA,
			onboardingStatus: "ELIGIBLE",
			business: {
				id: BUSINESS,
				name: "Example Business",
				tosStatus: "NOT_STARTED",
			},
			appId: APP,
			mmApiEnabled: false,
			activatedNow: false,
		});
		expect(markWabaMmApiOnboardedMock).not.toHaveBeenCalled();
		expect(res.raw).not.toContain(TOKEN);
	});

	it("keeps PENDING_INTERNAL_SETUP inactive", async () => {
		wabaReply = {
			body: { marketing_messages_onboarding_status: "PENDING_INTERNAL_SETUP" },
		};
		const res = await read(await POST());
		expect(res.body).toMatchObject({
			onboardingStatus: "PENDING_INTERNAL_SETUP",
			mmApiEnabled: false,
		});
		expect(markWabaMmApiOnboardedMock).not.toHaveBeenCalled();
	});

	it("activates MM API for this workspace's WABA once Meta reports ONBOARDED", async () => {
		wabaReply = { body: { marketing_messages_onboarding_status: "ONBOARDED" } };

		const res = await read(await POST());

		expect(markWabaMmApiOnboardedMock).toHaveBeenCalledTimes(1);
		expect(markWabaMmApiOnboardedMock).toHaveBeenCalledWith(expect.anything(), {
			workspaceId: WS,
			wabaId: WABA,
		});
		expect(res.body).toMatchObject({
			onboardingStatus: "ONBOARDED",
			mmApiEnabled: true,
			activatedNow: true,
		});
	});

	it("does not rewrite when already active", async () => {
		signed = true;
		wabaReply = { body: { marketing_messages_onboarding_status: "ONBOARDED" } };
		const res = await read(await POST());
		expect(markWabaMmApiOnboardedMock).not.toHaveBeenCalled();
		expect(res.body).toMatchObject({ mmApiEnabled: true, activatedNow: false });
	});

	it("surfaces Meta's error instead of swallowing it", async () => {
		wabaReply = {
			status: 400,
			body: {
				error: {
					message: "(#100) Tried accessing nonexisting field",
					code: 100,
					fbtrace_id: "trace-1",
				},
			},
		};
		const res = await read(await POST());
		expect(res).toMatchObject({
			status: 502,
			body: {
				error: "meta_status_failed",
				meta: {
					code: 100,
					message: "(#100) Tried accessing nonexisting field",
				},
			},
		});
		expect(res.raw).not.toContain(TOKEN);
	});

	it("needs a saved WABA and token", async () => {
		resolveWabaManagementAccessTokenMock.mockResolvedValue(undefined);
		expect(await read(await POST())).toMatchObject({
			status: 400,
			body: { error: "missing_access_token" },
		});
		getSettingsOverviewMock.mockResolvedValue({ channel: { wabaId: "" } });
		expect(await read(await POST())).toMatchObject({
			status: 400,
			body: { error: "missing_waba_id" },
		});
	});

	it("rejects unauthenticated requests", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		expect((await POST()).status).toBe(401);
	});

	it("retries signed when the tenant's app requires appsecret_proof", async () => {
		readWorkspaceSecretMock.mockResolvedValue("APP_SECRET_synthetic");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string) => {
				const url = new URL(input);
				fetchUrls.push(url);
				if (!url.searchParams.has("appsecret_proof")) {
					return new Response(
						JSON.stringify({
							error: {
								message:
									"API calls from the server require an appsecret_proof argument",
								code: 100,
							},
						}),
						{ status: 400 },
					);
				}
				return new Response(
					JSON.stringify(
						url.pathname.endsWith("/app")
							? { id: APP }
							: { marketing_messages_onboarding_status: "ELIGIBLE" },
					),
					{ status: 200 },
				);
			}),
		);

		const res = await read(await POST());

		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			onboardingStatus: "ELIGIBLE",
			appId: APP,
		});
		expect(
			fetchUrls.filter((url) => url.searchParams.has("appsecret_proof")),
		).toHaveLength(2);
		expect(res.raw).not.toContain("APP_SECRET_synthetic");
	});

	it("reconciles a second channel on the WABA even when the primary is active", async () => {
		signed = true;
		secondChannelSigned = false;
		wabaReply = { body: { marketing_messages_onboarding_status: "ONBOARDED" } };

		await read(await POST());

		expect(markWabaMmApiOnboardedMock).toHaveBeenCalledTimes(1);
	});
});
