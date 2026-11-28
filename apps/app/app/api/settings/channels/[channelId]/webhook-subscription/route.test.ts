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

import { GET, POST } from "./route";

// Synthetic identifiers and secrets only.
const WS = "ws-webhook-subscription";
const CHANNEL = "channel-1";
const WABA = "2000000000000001";
const PHONE = "1000000000000001";
const APP = "3000000000000001";
const TOKEN = "TOKEN_should_never_leak_0001";
const APP_SECRET = "APP_SECRET_should_never_leak";
const EXPECTED = `https://api.example.test/webhooks/meta?w=${WS}`;

type GraphReply = { status?: number; body: unknown };
let graph: Array<{ method: string; url: URL }> = [];
let replies: (method: string, url: URL) => GraphReply;

const signIn = () => {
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
};

const ctx = (channelId = CHANNEL) => ({
	params: Promise.resolve({ channelId }),
});
const read = async (response: Response) => {
	const raw = await response.text();
	return { status: response.status, raw, body: JSON.parse(raw) };
};

const subscribedApps = (ids: string[]) => ({
	data: ids.map((id) => ({
		whatsapp_business_api_data: { id, name: `App ${id}` },
	})),
});

beforeEach(() => {
	process.env.NEXT_PUBLIC_API_URL = "https://api.example.test/";
	graph = [];
	signIn();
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
	replies = (method, url) => {
		if (url.pathname.endsWith("/subscribed_apps")) {
			return method === "POST"
				? { body: { success: true } }
				: { body: subscribedApps([]) };
		}
		if (url.pathname.endsWith("/app")) {
			return { body: { id: APP, name: "Tenant App" } };
		}
		return { body: { id: PHONE } }; // no webhook_configuration set
	};
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string, init?: RequestInit) => {
			const url = new URL(input);
			const method = init?.method ?? "GET";
			graph.push({ method, url });
			const reply = replies(method, url);
			return new Response(JSON.stringify(reply.body), {
				status: reply.status ?? 200,
				headers: { "content-type": "application/json" },
			});
		}),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	delete process.env.NEXT_PUBLIC_API_URL;
});

describe("GET webhook-subscription", () => {
	it("reports an unsubscribed WABA and a missing callback without writing", async () => {
		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			wabaId: WABA,
			tokenApp: { id: APP, name: "Tenant App" },
			subscribed: false,
			expectedCallbackUrl: EXPECTED,
			callback: { application: null, phoneNumber: null },
			callbackMatches: false,
		});
		expect(graph.every((call) => call.method === "GET")).toBe(true);
		expect(res.raw).not.toContain(TOKEN);
		expect(res.raw).not.toContain(APP_SECRET);
	});

	it("matches a subscribed WABA and Switchbord's callback", async () => {
		replies = (_method, url) =>
			url.pathname.endsWith("/subscribed_apps")
				? { body: subscribedApps(["999", APP]) }
				: url.pathname.endsWith("/app")
					? { body: { id: APP, name: "Tenant App" } }
					: { body: { webhook_configuration: { application: EXPECTED } } };

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body).toMatchObject({ subscribed: true, callbackMatches: true });
	});

	it("flags a callback pointing elsewhere (most specific level wins)", async () => {
		replies = (_method, url) =>
			url.pathname.endsWith("/subscribed_apps")
				? { body: subscribedApps([APP]) }
				: url.pathname.endsWith("/app")
					? { body: { id: APP } }
					: {
							body: {
								webhook_configuration: {
									application: EXPECTED,
									whatsapp_business_account: "https://other.example/hook",
								},
							},
						};

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body.callbackMatches).toBe(false);
	});

	it.each([
		// Ingest finds the workspace by verify token / phone / WABA without ?w=.
		[
			"Switchbord ingest without ?w=",
			"https://api.example.test/webhooks/meta",
			true,
			"no_workspace_hint",
		],
		[
			"the /webhooks/whatsapp ingest path",
			`https://api.example.test/webhooks/whatsapp?w=${WS}`,
			true,
			"matches",
		],
		[
			"another workspace's ?w=",
			"https://api.example.test/webhooks/meta?w=ws-someone-else",
			null,
			"other_workspace_hint",
		],
		[
			"a Switchbord path that is not ingest",
			`https://api.example.test/webhooks/resend?w=${WS}`,
			false,
			"mismatch",
		],
		[
			"another host",
			`https://elsewhere.example.test/webhooks/meta?w=${WS}`,
			false,
			"mismatch",
		],
		["not a URL", "not a url", false, "mismatch"],
	] as const)("classifies a callback on %s", async (_name, url, matches, status) => {
		replies = (_method, requestUrl) =>
			requestUrl.pathname.endsWith("/subscribed_apps")
				? { body: subscribedApps([APP]) }
				: requestUrl.pathname.endsWith("/app")
					? { body: { id: APP } }
					: { body: { webhook_configuration: { application: url } } };

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body).toMatchObject({
			callbackMatches: matches,
			callbackStatus: status,
		});
	});

	it("reports a missing callback as missing, and an unread one as unknown", async () => {
		const missing = await read(await GET(new Request("http://x"), ctx()));
		expect(missing.body).toMatchObject({
			callbackMatches: false,
			callbackStatus: "missing",
		});

		replies = (_method, url) =>
			url.pathname.endsWith("/subscribed_apps")
				? { body: subscribedApps([APP]) }
				: url.pathname.endsWith("/app")
					? { body: { id: APP } }
					: { status: 500, body: { error: { code: 2 } } };
		const unread = await read(await GET(new Request("http://x"), ctx()));
		expect(unread.body).toMatchObject({
			callbackMatches: null,
			callbackStatus: null,
		});
	});

	it("retries signed only when Meta demands appsecret_proof", async () => {
		replies = (_method, url) => {
			if (!url.searchParams.has("appsecret_proof")) {
				return {
					status: 400,
					body: {
						error: {
							message:
								"API calls from the server require an appsecret_proof argument",
							code: 100,
						},
					},
				};
			}
			return url.pathname.endsWith("/subscribed_apps")
				? { body: subscribedApps([APP]) }
				: url.pathname.endsWith("/app")
					? { body: { id: APP } }
					: { body: { webhook_configuration: { application: EXPECTED } } };
		};

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body).toMatchObject({ subscribed: true, callbackMatches: true });
		const signed = graph.filter((call) =>
			call.url.searchParams.has("appsecret_proof"),
		);
		expect(signed).toHaveLength(3);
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

describe("POST webhook-subscription", () => {
	it("subscribes the WABA once, then re-reads the state", async () => {
		let subscribed = false;
		replies = (method, url) => {
			if (url.pathname.endsWith("/subscribed_apps")) {
				if (method === "POST") {
					subscribed = true;
					return { body: { success: true } };
				}
				return { body: subscribedApps(subscribed ? [APP] : []) };
			}
			return url.pathname.endsWith("/app")
				? { body: { id: APP } }
				: { body: { webhook_configuration: { application: EXPECTED } } };
		};

		const res = await read(await POST(new Request("http://x"), ctx()));

		expect(res.status).toBe(200);
		expect(res.body.subscribed).toBe(true);
		const writes = graph.filter((call) => call.method === "POST");
		expect(writes).toHaveLength(1);
		expect(writes[0]?.url.pathname).toBe(`/v25.0/${WABA}/subscribed_apps`);
		expect(res.raw).not.toContain(TOKEN);
	});

	it("reports Meta's refusal without leaking credentials", async () => {
		replies = (method, url) =>
			method === "POST"
				? {
						status: 403,
						body: { error: { message: "(#200) Permissions error", code: 200 } },
					}
				: url.pathname.endsWith("/subscribed_apps")
					? { body: subscribedApps([]) }
					: url.pathname.endsWith("/app")
						? { body: { id: APP } }
						: { body: {} };

		const res = await read(await POST(new Request("http://x"), ctx()));

		expect(res).toMatchObject({
			status: 502,
			body: {
				error: "meta_subscribe_failed",
				meta: { code: 200, message: "(#200) Permissions error" },
			},
		});
		expect(res.raw).not.toContain(TOKEN);
		expect(res.raw).not.toContain(APP_SECRET);
	});

	it("never POSTs when the WABA is already subscribed (keeps any callback override)", async () => {
		replies = (_method, url) =>
			url.pathname.endsWith("/subscribed_apps")
				? { body: subscribedApps([APP]) }
				: url.pathname.endsWith("/app")
					? { body: { id: APP } }
					: { body: {} };

		const res = await read(await POST(new Request("http://x"), ctx()));

		expect(res.status).toBe(200);
		expect(res.body.subscribed).toBe(true);
		expect(graph.filter((call) => call.method === "POST")).toHaveLength(0);
	});

	it("refuses to write when the subscription state is unknown", async () => {
		replies = (_method, url) =>
			url.pathname.endsWith("/app")
				? { status: 500, body: { error: { message: "boom", code: 1 } } }
				: url.pathname.endsWith("/subscribed_apps")
					? { body: subscribedApps(["9999999999"]) }
					: { body: {} };

		const res = await read(await POST(new Request("http://x"), ctx()));

		expect(res).toMatchObject({
			status: 409,
			body: { error: "subscription_state_unknown" },
		});
		expect(graph.filter((call) => call.method === "POST")).toHaveLength(0);
	});
});

describe("unknown token app", () => {
	it("reports subscription as unknown, not subscribed, when /app fails", async () => {
		replies = (_method, url) =>
			url.pathname.endsWith("/app")
				? { status: 500, body: { error: { message: "boom", code: 1 } } }
				: url.pathname.endsWith("/subscribed_apps")
					? { body: subscribedApps(["9999999999"]) }
					: { body: {} };

		const res = await read(await GET(new Request("http://x"), ctx()));

		expect(res.body.subscribed).toBeNull();
	});
});
