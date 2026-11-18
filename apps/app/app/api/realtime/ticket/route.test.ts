// @vitest-environment node
// BORD-1102 RT-3: POST /api/realtime/ticket. The route, the access chain, the
// ticket issuer, the ES256 signer and the Lambda authorizer are real; auth,
// the membership lookup and the service-role client are fakes. The signing key
// pair is generated at test time.
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRealtimeAuthorizer } from "../../../../../../packages/realtime/src/authorizer/handler";
import { verifyRealtimeTicket } from "../../../../../../packages/realtime/src/ticket/ticket";

const WS_A = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const WS_B = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";
const SUFFIX_A = "0123456789abcdef";
const SUFFIX_B = "fedcba9876543210";
const USER_A = "5d1c9e2a-7b3f-4a6e-9c8d-1e2f3a4b5c6d";
const USER_NONE = "7f3e1a4c-9d5b-4c8a-9e0f-3a4b5c6d7e8f";
const ORIGIN = "https://app.example.test";
const KID = "rt3-route-test";
const HTTP_DOMAIN = "rt3testapi.appsync-api.eu-south-1.amazonaws.com";
const REALTIME_DOMAIN =
	"rt3testapi.appsync-realtime-api.eu-south-1.amazonaws.com";

const fake = vi.hoisted(() => {
	const memberships = new Map<string, string[]>();
	const channelKeys = new Map<string, string>();
	const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
	const admin = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			rpcCalls.push({ fn, args });
			const key = channelKeys.get(String(args.p_workspace_id));
			if (fn !== "realtime_ensure_workspace_state" || !key) {
				return { data: null, error: { message: "unexpected rpc" } };
			}
			return { data: { channel_key: key, last_seq: 17 }, error: null };
		},
	};
	return { memberships, channelKeys, rpcCalls, admin };
});

const authMock = vi.hoisted(() => vi.fn());
const resolveAccess = vi.hoisted(() =>
	vi.fn(
		async (input: {
			readonly userId: string;
			readonly preferredWorkspaceId?: string | null;
		}) => {
			const own = fake.memberships.get(input.userId) ?? [];
			if (own.length === 0) return { status: "no_workspace", workspace: null };
			const id =
				input.preferredWorkspaceId && own.includes(input.preferredWorkspaceId)
					? input.preferredWorkspaceId
					: own[0];
			return { status: "active", workspace: { id } };
		},
	),
);

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("../../../../../../packages/database/src/admin-client", () => ({
	createAdminClient: () => fake.admin,
}));
vi.mock("@repo/database", async () => {
	const relay = await import(
		"../../../../../../packages/database/src/realtime-relay"
	);
	relay.setRealtimeModuleLoadersForTests({
		server: () =>
			import("../../../../../../packages/realtime/src/server/index"),
		contract: () => import("../../../../../../packages/realtime/src/v2/index"),
	});
	return {
		...relay,
		resolveOperatorWorkspaceAccess: resolveAccess,
		getSettingsOverview: vi.fn(),
		getUserSettingsProfile: vi.fn(),
		getUserWorkspaces: vi.fn(),
	};
});

const { POST } = await import("./route");

const { privateKey, publicKey } = generateKeyPairSync("ec", {
	namedCurve: "P-256",
});
const signingPem = privateKey
	.export({ type: "pkcs8", format: "pem" })
	.toString();
const verifyingPem = publicKey
	.export({ type: "spki", format: "pem" })
	.toString();

const post = (
	headers: Record<string, string> = { origin: ORIGIN },
	query = "",
	body?: unknown,
) =>
	POST(
		new Request(`${ORIGIN}/api/realtime/ticket${query}`, {
			method: "POST",
			headers,
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		}),
	);

const signIn = (userId: string | null) =>
	authMock.mockResolvedValue({
		userId,
		user: userId ? { email: null, email_confirmed_at: null } : null,
	});

const authorize = createRealtimeAuthorizer({
	ticketPublicKeys: JSON.stringify({ [KID]: verifyingPem }),
	log: () => undefined,
	logError: () => undefined,
});

const authorizerEvent = (
	ticket: string,
	operation: string,
	channel: string | null,
) => ({
	authorizationToken: ticket,
	requestContext: {
		apiId: "api-1",
		accountId: "000000000000",
		requestId: "req-1",
		operation,
		channelNamespaceName: channel === null ? null : "ws",
		channel,
	},
	requestHeaders: {},
});

beforeEach(() => {
	vi.stubEnv("REALTIME_BACKEND", "both");
	vi.stubEnv("REALTIME_TICKET_PRIVATE_KEY", signingPem);
	vi.stubEnv("REALTIME_TICKET_KEY_ID", KID);
	vi.stubEnv("REALTIME_APPSYNC_HTTP_DOMAIN", HTTP_DOMAIN);
	vi.stubEnv("REALTIME_APPSYNC_REALTIME_DOMAIN", REALTIME_DOMAIN);
	fake.rpcCalls.length = 0;
	fake.memberships.clear();
	fake.memberships.set(USER_A, [WS_A]);
	fake.channelKeys.clear();
	fake.channelKeys.set(WS_A, SUFFIX_A);
	fake.channelKeys.set(WS_B, SUFFIX_B);
	signIn(USER_A);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe("POST /api/realtime/ticket", () => {
	it.each([
		undefined,
		"supabase",
		"SUPABASE",
	])("REALTIME_BACKEND=%j: 404 before any auth, key or database work", async (value) => {
		vi.stubEnv("REALTIME_BACKEND", value);
		const response = await post();
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(authMock).not.toHaveBeenCalled();
		expect(fake.rpcCalls).toEqual([]);
	});

	it.each([
		["a foreign Origin", { origin: "https://evil.example" }],
		[
			"a foreign Origin claiming same-origin",
			{ origin: "https://evil.example", "sec-fetch-site": "same-origin" },
		],
		["Origin null", { origin: "null" }],
		["a sibling subdomain", { origin: "https://evil.app.example.test" }],
		["another scheme", { origin: "http://app.example.test" }],
		["no Origin, cross-site fetch", { "sec-fetch-site": "cross-site" }],
		["no Origin, same-site fetch", { "sec-fetch-site": "same-site" }],
		["no Origin and no fetch metadata", {}],
	])("403 cross_site for %s, before auth", async (_name, headers) => {
		const response = await post(headers);
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "cross_site" });
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(authMock).not.toHaveBeenCalled();
		expect(fake.rpcCalls).toEqual([]);
	});

	it("401 without a session, 403 without an active workspace", async () => {
		signIn(null);
		expect((await post()).status).toBe(401);
		signIn(USER_NONE);
		expect(
			(await post({ origin: ORIGIN, cookie: `sw_workspace_id=${WS_B}` }))
				.status,
		).toBe(403);
		expect(fake.rpcCalls).toEqual([]);
	});

	it.each([
		["REALTIME_TICKET_PRIVATE_KEY", undefined],
		["REALTIME_TICKET_PRIVATE_KEY", "garbage"],
		["REALTIME_TICKET_KEY_ID", undefined],
		["REALTIME_APPSYNC_REALTIME_DOMAIN", undefined],
		["REALTIME_APPSYNC_HTTP_DOMAIN", undefined],
	])("503 realtime_unconfigured when %s=%j (logged without the key)", async (name, value) => {
		vi.stubEnv(name, value);
		const errors: unknown[] = [];
		vi.spyOn(console, "error").mockImplementation((...args) => {
			errors.push(...args);
		});
		const response = await post();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "realtime_unconfigured" });
		expect(fake.rpcCalls).toEqual([]);
		expect(JSON.stringify(errors)).not.toContain(signingPem.split("\n")[1]);
	});

	it.each([
		["Origin", { origin: ORIGIN }],
		["Sec-Fetch-Site only", { "sec-fetch-site": "same-origin" }],
	])("200 (%s): a ticket that authorizes exactly the caller's channel", async (_name, headers) => {
		const logged: unknown[] = [];
		for (const level of ["log", "info", "warn", "error"] as const) {
			vi.spyOn(console, level).mockImplementation((...args) => {
				logged.push(...args);
			});
		}
		const before = Date.now();
		const response = await post(headers);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const body = await response.json();
		const channel = `/ws/${WS_A}/${SUFFIX_A}`;
		expect(body).toEqual({
			ticket: expect.any(String),
			expiresAt: expect.any(String),
			channel,
			realtimeDomain: REALTIME_DOMAIN,
			httpDomain: HTTP_DOMAIN,
			headSeq: 17,
		});
		const expiresIn = Date.parse(body.expiresAt) - before;
		expect(expiresIn).toBeGreaterThan(890_000);
		expect(expiresIn).toBeLessThanOrEqual(900_000);

		const verified = verifyRealtimeTicket(body.ticket, {
			publicKeys: { [KID]: verifyingPem },
		});
		expect(verified).toMatchObject({
			ok: true,
			claims: { sub: USER_A, ws: WS_A, ch: channel },
		});
		expect(
			await authorize(authorizerEvent(body.ticket, "EVENT_SUBSCRIBE", channel)),
		).toMatchObject({
			isAuthorized: true,
			handlerContext: { uid: USER_A, ws: WS_A, ch: channel },
		});
		for (const other of [
			`/ws/${WS_B}/${SUFFIX_B}`,
			`/ws/${WS_A}/${SUFFIX_B}`,
			`/ws/${WS_A}/*`,
			"/ws/*",
		]) {
			expect(
				await authorize(authorizerEvent(body.ticket, "EVENT_SUBSCRIBE", other)),
			).toMatchObject({ isAuthorized: false });
		}
		expect(JSON.stringify(logged)).not.toContain(body.ticket);
	});

	it("tenant isolation: hints for B in query, body, header and cookie still yield A's channel", async () => {
		const response = await post(
			{
				origin: ORIGIN,
				"content-type": "application/json",
				cookie: `sw_workspace_id=${WS_B}`,
				"x-workspace-id": WS_B,
			},
			`?workspaceId=${WS_B}&channel=/ws/${WS_B}/${SUFFIX_B}`,
			{ workspaceId: WS_B, channel: `/ws/${WS_B}/${SUFFIX_B}` },
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.channel).toBe(`/ws/${WS_A}/${SUFFIX_A}`);
		expect(JSON.stringify(body)).not.toContain(WS_B);
		expect(fake.rpcCalls).toEqual([
			{
				fn: "realtime_ensure_workspace_state",
				args: { p_workspace_id: WS_A },
			},
		]);
		const verified = verifyRealtimeTicket(body.ticket, {
			publicKeys: { [KID]: verifyingPem },
		});
		expect(verified).toMatchObject({ ok: true, claims: { ws: WS_A } });
	});
});
