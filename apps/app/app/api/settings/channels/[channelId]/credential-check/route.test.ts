import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessForRequestMock = vi.hoisted(() => vi.fn());
const listChannelsMock = vi.hoisted(() => vi.fn());
const resolveWabaManagementAccessTokenMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest:
		resolveOperatorWorkspaceAccessForRequestMock,
}));
vi.mock("@repo/database", () => ({
	createAdminClient: () => ({}),
	listChannels: listChannelsMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
	resolveWabaManagementAccessToken: resolveWabaManagementAccessTokenMock,
}));
vi.mock("@repo/whatsapp", () => ({ resolveProviderApiVersion: () => "v25.0" }));
vi.mock("@repo/whatsapp/onboarding", () => ({
	appSecretProof: (token: string, secret: string) =>
		`proof-${token.length}-${secret.length}`,
}));

import { GET } from "./route";

// Synthetic identifiers and secrets only.
const WS = "ws-credential-check";
const CHANNEL = "channel-1";
const WABA = "2000000000000001";
const PHONE = "1000000000000001";
const APP = "3000000000000001";
const TOKEN = "TOKEN_should_never_leak_0002";
const APP_SECRET = "APP_SECRET_should_never_leak_2";

type GraphReply = { status?: number; body: unknown };
let graph: Array<{ method: string; url: URL; auth: string | null }> = [];
let replies: (url: URL) => GraphReply;

const ctx = (channelId = CHANNEL) => ({
	params: Promise.resolve({ channelId }),
});
const read = async (response: Response) => {
	const raw = await response.text();
	return { status: response.status, raw, body: JSON.parse(raw) };
};
const metaError = (code: number, message = "synthetic Meta error") => ({
	status: 400,
	body: { error: { code, message } },
});

const okReplies = (url: URL): GraphReply => {
	if (url.pathname.endsWith("/app")) {
		return { body: { id: APP, name: "Tenant App" } };
	}
	if (url.pathname.endsWith("/phone_numbers")) {
		return {
			body: {
				data: [
					{
						id: PHONE,
						display_phone_number: "+1 555 0100",
						quality_rating: "GREEN",
						throughput: { level: "STANDARD" },
					},
				],
			},
		};
	}
	return { body: { id: WABA, name: "Example WABA" } };
};

beforeEach(() => {
	graph = [];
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
	listChannelsMock.mockResolvedValue([
		{
			id: CHANNEL,
			provider: "meta_whatsapp_cloud",
			wabaId: WABA,
			phoneNumberId: PHONE,
		},
	]);
	resolveWabaManagementAccessTokenMock.mockResolvedValue(TOKEN);
	readWorkspaceSecretMock.mockResolvedValue(APP_SECRET);
	replies = okReplies;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string, init?: RequestInit) => {
			const url = new URL(input);
			const headers = new Headers(init?.headers);
			graph.push({
				method: init?.method ?? "GET",
				url,
				auth: headers.get("Authorization"),
			});
			const reply = replies(url);
			return new Response(JSON.stringify(reply.body), {
				status: reply.status ?? 200,
				headers: { "content-type": "application/json" },
			});
		}),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe("GET credential-check", () => {
	it("reports a working token, its app, the visible WABA and live number quality without writing", async () => {
		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			wabaId: WABA,
			tokenValid: true,
			app: { id: APP, name: "Tenant App" },
			wabaVisible: true,
			waba: { id: WABA, name: "Example WABA" },
			numbers: [
				{
					id: PHONE,
					displayPhoneNumber: "+1 555 0100",
					qualityRating: "GREEN",
					throughputLevel: "STANDARD",
				},
			],
			errors: [],
		});
		expect(graph.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);
		expect(graph.map((call) => call.url.pathname).sort()).toEqual(
			[`/v25.0/${WABA}`, `/v25.0/${WABA}/phone_numbers`, "/v25.0/app"].sort(),
		);
		// The token travels in the header only, never in the URL or response.
		expect(graph.every((call) => call.auth === `Bearer ${TOKEN}`)).toBe(true);
		expect(graph.some((call) => call.url.href.includes(TOKEN))).toBe(false);
		expect(res.raw).not.toContain(TOKEN);
		expect(res.raw).not.toContain(APP_SECRET);
		expect(resolveWabaManagementAccessTokenMock).toHaveBeenCalledWith(
			expect.anything(),
			{ workspaceId: WS, wabaId: WABA },
		);
	});

	it("reports a token Meta rejects (code 190) and leaves WABA visibility unknown", async () => {
		replies = () => metaError(190, "Error validating access token");

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			tokenValid: false,
			app: null,
			wabaVisible: null,
			waba: null,
			numbers: [],
		});
		expect(res.body.errors.map((e: { step: string }) => e.step).sort()).toEqual(
			["app", "phone_numbers", "waba"],
		);
		expect(res.raw).not.toContain(TOKEN);
	});

	it("reports a valid token that cannot see the WABA", async () => {
		replies = (url) =>
			url.pathname.endsWith("/app")
				? okReplies(url)
				: metaError(100, "Object does not exist or missing permissions");

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body).toMatchObject({
			tokenValid: true,
			app: { id: APP },
			wabaVisible: false,
			waba: null,
		});
	});

	it("keeps both verdicts unknown when Meta's answers say nothing about them", async () => {
		replies = () => ({ status: 500, body: { error: { code: 2 } } });

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body).toMatchObject({ tokenValid: null, wabaVisible: null });
	});

	it("checks the token and app only when the channel has no real WABA id", async () => {
		listChannelsMock.mockResolvedValue([
			{
				id: CHANNEL,
				provider: "meta_whatsapp_cloud",
				wabaId: "waba-default",
				phoneNumberId: "",
			},
		]);

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body).toMatchObject({
			wabaId: null,
			tokenValid: true,
			app: { id: APP },
			wabaVisible: null,
			waba: null,
			numbers: [],
		});
		expect(graph.map((call) => call.url.pathname)).toEqual(["/v25.0/app"]);
		expect(resolveWabaManagementAccessTokenMock).toHaveBeenCalledWith(
			expect.anything(),
			{ workspaceId: WS, wabaId: null },
		);
	});

	it("retries signed only when Meta demands appsecret_proof", async () => {
		replies = (url) =>
			url.searchParams.has("appsecret_proof")
				? okReplies(url)
				: metaError(
						100,
						"API calls from the server require an appsecret_proof argument",
					);

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body).toMatchObject({ tokenValid: true, wabaVisible: true });
		expect(
			graph.filter((call) => call.url.searchParams.has("appsecret_proof")),
		).toHaveLength(3);
		expect(res.raw).not.toContain(APP_SECRET);
	});

	it("does not reveal another workspace's channel", async () => {
		const res = await read(await GET(new Request("http://x"), ctx("other")));
		expect(res).toMatchObject({
			status: 404,
			body: { error: "channel_not_found" },
		});
		expect(graph).toHaveLength(0);
	});

	it("refuses a channel that is not a WhatsApp Cloud API channel", async () => {
		listChannelsMock.mockResolvedValue([
			{ id: CHANNEL, provider: "website_widget", wabaId: WABA },
		]);
		const res = await read(await GET(new Request("http://x"), ctx()));
		expect(res).toMatchObject({
			status: 409,
			body: { error: "channel_not_whatsapp" },
		});
		expect(graph).toHaveLength(0);
	});

	it("requires a stored management token (no hosted env fallback)", async () => {
		resolveWabaManagementAccessTokenMock.mockResolvedValue(undefined);
		const res = await read(await GET(new Request("http://x"), ctx()));
		expect(res).toMatchObject({
			status: 400,
			body: { error: "missing_access_token" },
		});
		expect(graph).toHaveLength(0);
	});

	it("rejects unauthenticated requests", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		expect((await GET(new Request("http://x"), ctx())).status).toBe(401);
		expect(graph).toHaveLength(0);
	});
});
