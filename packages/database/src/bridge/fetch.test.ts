/**
 * BORD-1108 (DATA P3): createDbBackendFetch. Supabase mode is the base fetch
 * itself; bridge mode reroutes only `${NEXT_PUBLIC_SUPABASE_URL}/rest/v1/*`
 * to BRIDGE_URL with a bridge JWT and no Supabase key, and passes every other
 * URL through untouched (same objects).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@supabase/supabase-js";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { DbBackendConfigError } from "./config";
import { createDbBackendFetch } from "./fetch";
import { clearBridgeJwtCache } from "./jwt";

const SECRET = "unit-test-bridge-hmac-key-not-used-anywhere-else";
const SERVICE_KEY = "unit-test-supabase-service-key";
const SUPABASE_URL = "https://abcdefghijklmnop.supabase.co";
const BRIDGE_URL = "https://abc123.execute-api.eu-south-1.amazonaws.com/sb12";
const BRIDGE_REST = `${BRIDGE_URL}/rest/v1`;
const WS = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const FICTIONAL_PHONE = "+15550100042";

const bridgeEnv = (overrides: Record<string, string | undefined> = {}) => ({
	DB_BACKEND: "bridge",
	BRIDGE_URL,
	BRIDGE_JWT_SECRET: SECRET,
	NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
	...overrides,
});

type Recorded = {
	readonly input: unknown;
	readonly init: RequestInit | undefined;
	readonly url: string;
	readonly method: string;
	readonly headers: Record<string, string>;
	readonly body: string | null;
};

const recordingFetch = (
	respond: (url: string) => Response | Promise<Response> = () =>
		new Response("[]", {
			status: 200,
			headers: { "content-type": "application/json" },
		}),
) => {
	const calls: Recorded[] = [];
	const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		calls.push({
			input,
			init,
			url: request.url,
			method: request.method,
			headers: Object.fromEntries(request.headers),
			body: request.body ? await request.text() : null,
		});
		return respond(request.url);
	});
	return { fetch: fn as unknown as typeof fetch, mock: fn, calls };
};

const verifyBridgeBearer = (authorization: string | undefined) => {
	expect(authorization).toMatch(
		/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
	);
	const token = (authorization as string).slice("Bearer ".length);
	const [header, payload, signature] = token.split(".");
	const expected = createHmac("sha256", SECRET)
		.update(`${header}.${payload}`)
		.digest();
	const actual = Buffer.from(signature, "base64url");
	expect(
		actual.length === expected.length && timingSafeEqual(actual, expected),
	).toBe(true);
	return {
		token,
		header: JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
		claims: JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
	};
};

beforeEach(() => clearBridgeJwtCache());

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	clearBridgeJwtCache();
});

describe("supabase mode (default): the base fetch itself", () => {
	it.each([
		[{}],
		[{ DB_BACKEND: "" }],
		[{ DB_BACKEND: "supabase" }],
		// Bridge settings alone never switch the backend.
		[{ BRIDGE_URL: "http://example.com", BRIDGE_JWT_SECRET: "short" }],
	])("%j", (env) => {
		const base = recordingFetch().fetch;
		expect(createDbBackendFetch(base, { role: "service_role" }, { env })).toBe(
			base,
		);
		// The identity is not used (nor validated) when the flag is off.
		expect(
			createDbBackendFetch(base, { role: "authenticated" } as never, { env }),
		).toBe(base);
	});

	it("an unknown DB_BACKEND throws at creation", () => {
		const base = recordingFetch();
		expect(() =>
			createDbBackendFetch(
				base.fetch,
				{ role: "service_role" },
				{ env: { DB_BACKEND: "aurora" } },
			),
		).toThrow(DbBackendConfigError);
		expect(base.mock).not.toHaveBeenCalled();
	});
});

describe("bridge mode: fail closed at creation", () => {
	it.each([
		[
			"missing BRIDGE_URL",
			bridgeEnv({ BRIDGE_URL: undefined }),
			{ role: "service_role" },
		],
		[
			"http to a public host",
			bridgeEnv({ BRIDGE_URL: "http://bridge.example.com" }),
			{ role: "service_role" },
		],
		[
			"short secret",
			bridgeEnv({ BRIDGE_JWT_SECRET: "too-short" }),
			{ role: "service_role" },
		],
		[
			"missing secret",
			bridgeEnv({ BRIDGE_JWT_SECRET: undefined }),
			{ role: "service_role" },
		],
		[
			"bad TTL",
			bridgeEnv({ BRIDGE_JWT_TTL_SECONDS: "soon" }),
			{ role: "service_role" },
		],
		["authenticated without sub", bridgeEnv(), { role: "authenticated" }],
		["non-UUID sub", bridgeEnv(), { role: "authenticated", sub: "user-1" }],
		["role outside the allowlist", bridgeEnv(), { role: "postgres" }],
	])("%s", (_label, env, identity) => {
		const base = recordingFetch();
		expect(() =>
			createDbBackendFetch(base.fetch, identity as never, { env }),
		).toThrow(DbBackendConfigError);
		expect(base.mock).not.toHaveBeenCalled();
	});
});

describe("bridge mode: /rest/v1 rewrite", () => {
	const QUERY =
		"select=id,status,contact:contacts(id,display_name)&workspace_id=eq.11111111-1111-4111-8111-111111111111" +
		"&or=(status.eq.open,unread_count.gt.0)&display_name=ilike.*a%20b%2Cc*&order=last_message_at.desc.nullslast&limit=60&offset=0";

	it("string input: URL, query (byte-exact), method, headers, body", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const headers = new Headers({
			apikey: SERVICE_KEY,
			Authorization: `Bearer ${SERVICE_KEY}`,
			"Accept-Profile": "public",
			Prefer: "count=exact",
			"X-Client-Info": "supabase-js-node/2.104.1",
		});
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/conversations?${QUERY}`, {
			method: "GET",
			headers,
		});
		expect(base.calls).toHaveLength(1);
		const [call] = base.calls;
		expect(call.url).toBe(`${BRIDGE_REST}/conversations?${QUERY}`);
		expect(call.input).toBe(`${BRIDGE_REST}/conversations?${QUERY}`);
		expect(call.method).toBe("GET");
		expect(call.headers.apikey).toBeUndefined();
		const { header, claims } = verifyBridgeBearer(call.headers.authorization);
		expect(header).toStrictEqual({ alg: "HS256", typ: "JWT" });
		expect(claims).toMatchObject({
			iss: "sb12-app",
			aud: "sb12-bridge",
			role: "service_role",
		});
		expect(claims.sub).toBeUndefined();
		expect(call.headers).toStrictEqual({
			"accept-profile": "public",
			authorization: call.headers.authorization,
			prefer: "count=exact",
			"x-client-info": "supabase-js-node/2.104.1",
		});
		expect(call.body).toBeNull();
		// The caller's headers object is not mutated.
		expect(headers.get("apikey")).toBe(SERVICE_KEY);
	});

	it("POST with a JSON body, plain-object headers in any case", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "authenticated", sub: USER },
			{ env: bridgeEnv() },
		);
		const body = JSON.stringify({
			workspace_id: WS,
			phone_e164: FICTIONAL_PHONE,
		});
		await bridgeFetch(
			`${SUPABASE_URL}/rest/v1/contacts?on_conflict=workspace_id,phone_e164&select=id`,
			{
				method: "POST",
				headers: {
					APIKEY: SERVICE_KEY,
					authorization: `Bearer ${SERVICE_KEY}`,
					"content-type": "application/json",
					prefer: "resolution=merge-duplicates,return=representation",
				},
				body,
			},
		);
		const [call] = base.calls;
		expect(call.url).toBe(
			`${BRIDGE_REST}/contacts?on_conflict=workspace_id,phone_e164&select=id`,
		);
		expect(call.method).toBe("POST");
		expect(call.body).toBe(body);
		expect(call.headers.apikey).toBeUndefined();
		expect(call.headers["content-type"]).toBe("application/json");
		expect(call.headers.prefer).toBe(
			"resolution=merge-duplicates,return=representation",
		);
		const { claims } = verifyBridgeBearer(call.headers.authorization);
		expect(claims).toMatchObject({ role: "authenticated", sub: USER });
	});

	it("URL input and header tuples", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		await bridgeFetch(
			new URL(`${SUPABASE_URL}/rest/v1/rpc/claim_next_outbox_job`),
			{
				method: "POST",
				headers: [
					["apikey", SERVICE_KEY],
					["Authorization", `Bearer ${SERVICE_KEY}`],
					["Content-Type", "application/json"],
				],
				body: JSON.stringify({ p_workspace_id: WS }),
			},
		);
		const [call] = base.calls;
		expect(call.url).toBe(`${BRIDGE_REST}/rpc/claim_next_outbox_job`);
		expect(call.headers.apikey).toBeUndefined();
		expect(call.body).toBe(JSON.stringify({ p_workspace_id: WS }));
		verifyBridgeBearer(call.headers.authorization);
	});

	it("Request input: method, body and the Request's own headers", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const request = new Request(
			`${SUPABASE_URL}/rest/v1/messages?id=eq.${WS}`,
			{
				method: "PATCH",
				headers: {
					apikey: SERVICE_KEY,
					Authorization: `Bearer ${SERVICE_KEY}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ status: "read" }),
			},
		);
		await bridgeFetch(request);
		const [call] = base.calls;
		expect(call.url).toBe(`${BRIDGE_REST}/messages?id=eq.${WS}`);
		expect(call.method).toBe("PATCH");
		expect(call.body).toBe(JSON.stringify({ status: "read" }));
		expect(call.headers.apikey).toBeUndefined();
		expect(call.headers["content-type"]).toBe("application/json");
		verifyBridgeBearer(call.headers.authorization);
	});

	it("non-normalised spellings of the Supabase REST URL are rerouted too", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		await bridgeFetch(
			"https://ABCDEFGHIJKLMNOP.supabase.co/rest/v1/workspaces?select=id",
		);
		await bridgeFetch(
			"https://abcdefghijklmnop.supabase.co:443/rest/v1/workspaces?select=id",
		);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1`);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1?select=id`);
		expect(base.calls.map((call) => call.url)).toStrictEqual([
			`${BRIDGE_REST}/workspaces?select=id`,
			`${BRIDGE_REST}/workspaces?select=id`,
			`${BRIDGE_REST}`,
			`${BRIDGE_REST}?select=id`,
		]);
		for (const call of base.calls)
			verifyBridgeBearer(call.headers.authorization);
	});

	it("a Supabase URL with a base path and a localhost/.internal bridge", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{
				env: bridgeEnv({ BRIDGE_URL: "http://postgrest.sb12.internal:8080/" }),
				supabaseUrl: "http://kong.local:8000/base/",
			},
		);
		await bridgeFetch(
			"http://kong.local:8000/base/rest/v1/templates?select=id",
		);
		await bridgeFetch("http://kong.local:8000/rest/v1/templates?select=id");
		expect(base.calls.map((call) => call.url)).toStrictEqual([
			"http://postgrest.sb12.internal:8080/rest/v1/templates?select=id",
			"http://kong.local:8000/rest/v1/templates?select=id",
		]);
	});

	it("reuses one bearer across calls", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/a`);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/b`);
		expect(base.calls[0].headers.authorization).toBe(
			base.calls[1].headers.authorization,
		);
	});

	// The decision is made on the WHATWG-normalised URL: host lower-cased with
	// one trailing dot dropped, default port elided, dot segments resolved,
	// %-encoded unreserved characters decoded and repeated slashes collapsed.
	it.each([
		[
			"trailing-dot host",
			"https://abcdefghijklmnop.supabase.co./rest/v1/contacts?select=id",
			"/contacts?select=id",
		],
		[
			"upper-case host, trailing dot and :443",
			"https://ABCDEFGHIJKLMNOP.SUPABASE.CO.:443/rest/v1/contacts",
			"/contacts",
		],
		[
			"%-encoded unreserved characters",
			`${SUPABASE_URL}/%72est/v1/contacts?select=id`,
			"/contacts?select=id",
		],
		[
			"%-encoded version and table",
			`${SUPABASE_URL}/rest/%76%31/%63ontacts`,
			"/contacts",
		],
		["leading double slash", `${SUPABASE_URL}//rest/v1/contacts`, "/contacts"],
		[
			"repeated slashes",
			`${SUPABASE_URL}/rest//v1///contacts//x`,
			"/contacts/x",
		],
		[
			"dot segments that end in /rest/v1",
			`${SUPABASE_URL}/auth/v1/../../rest/v1/./contacts`,
			"/contacts",
		],
		[
			"%2e dot segments",
			`${SUPABASE_URL}/x/%2e%2E/rest/v1/contacts`,
			"/contacts",
		],
	])("%s: string, URL and Request inputs go to the bridge", async (_label, url, rest) => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const supabaseHeaders = () => ({
			apikey: SERVICE_KEY,
			Authorization: `Bearer ${SERVICE_KEY}`,
		});
		await bridgeFetch(url, { headers: supabaseHeaders() });
		await bridgeFetch(new URL(url), { headers: supabaseHeaders() });
		await bridgeFetch(new Request(url, { headers: supabaseHeaders() }));
		const target = `${BRIDGE_REST}${rest}`;
		expect(base.calls.map((call) => call.url)).toStrictEqual([
			target,
			target,
			target,
		]);
		expect(base.calls[0].input).toBe(target);
		for (const call of base.calls) {
			expect(call.headers.apikey).toBeUndefined();
			verifyBridgeBearer(call.headers.authorization);
		}
	});

	it("the query string stays byte-exact; the path is the normalised remainder", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const query =
			"select=id,name&phone=eq.%2B39%20333&or=(a.eq.1,b.ilike.*x*)&q=%E2%82%AC&raw=a+b&dup=1&dup=2&enc=%72%2F%7e";
		await bridgeFetch(
			`https://ABCDEFGHIJKLMNOP.supabase.co.//%72est/v1//conversations?${query}`,
		);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/conversations?`);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/conversations#fragment?x=1`);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/rpc/a%20b%2Fc`);
		expect(base.calls.map((call) => call.input)).toStrictEqual([
			`${BRIDGE_REST}/conversations?${query}`,
			`${BRIDGE_REST}/conversations?`,
			`${BRIDGE_REST}/conversations`,
			// Only unreserved characters are decoded; %20 and %2F stay as sent.
			`${BRIDGE_REST}/rpc/a%20b%2Fc`,
		]);
	});

	it("Request input with init.headers: the init headers replace the Request's (fetch semantics), both sanitised", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const request = new Request(`${SUPABASE_URL}/rest/v1/contacts?select=id`, {
			method: "POST",
			headers: {
				apikey: SERVICE_KEY,
				Authorization: `Bearer ${SERVICE_KEY}`,
				"x-from-request": "1",
			},
			body: "{}",
		});
		await bridgeFetch(request, {
			headers: {
				apikey: SERVICE_KEY,
				authorization: `Bearer ${SERVICE_KEY}`,
				"x-from-init": "1",
			},
		});
		const [call] = base.calls;
		expect(call.url).toBe(`${BRIDGE_REST}/contacts?select=id`);
		expect(call.method).toBe("POST");
		expect(call.body).toBe("{}");
		expect(call.headers["x-from-request"]).toBeUndefined();
		expect(call.headers["x-from-init"]).toBe("1");
		expect(call.headers.apikey).toBeUndefined();
		// Exactly one Authorization value, the bridge JWT (never two, never the key).
		expect(call.headers.authorization).not.toContain(",");
		expect(call.headers.authorization).not.toContain(SERVICE_KEY);
		verifyBridgeBearer(call.headers.authorization);
	});

	it("bridge requests never follow redirects (redirect: error); pass-through ones are untouched", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/a`);
		await bridgeFetch(new URL(`${SUPABASE_URL}/rest/v1/b`), {
			redirect: "follow",
		});
		await bridgeFetch(
			new Request(`${SUPABASE_URL}/rest/v1/c`, { redirect: "manual" }),
		);
		const passthroughInit: RequestInit = { redirect: "follow" };
		await bridgeFetch(`${SUPABASE_URL}/auth/v1/user`, passthroughInit);
		expect(
			base.mock.mock.calls.map(
				([input, init]) => new Request(input, init).redirect,
			),
		).toStrictEqual(["error", "error", "error", "follow"]);
		expect(base.mock.mock.calls[3][1]).toBe(passthroughInit);
	});

	// decodeUnreserved makes one pass: "%%32%65" and "%2%65" decode to a new
	// "%2e", which fetch would resolve as a dot segment of the rewritten URL.
	it("a decoded path that spells new dot segments never leaves BRIDGE_URL", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
		const paths = [
			"%%32%65%%32%65/%%32%65%%32%65/%%32%65%%32%65/prod/rest/v1/contacts",
			"%2%65%2%65/x",
		];
		for (const env of [
			bridgeEnv(),
			bridgeEnv({ BRIDGE_URL: "https://bridge.example.com/sb12" }),
			bridgeEnv({ BRIDGE_URL: "https://bridge.example.com" }),
			bridgeEnv({ DB_BRIDGE_TIMING: "log" }),
		]) {
			const base = recordingFetch();
			const bridgeFetch = createDbBackendFetch(
				base.fetch,
				{ role: "service_role" },
				{ env },
			);
			for (const path of paths) {
				const url = `${SUPABASE_URL}/rest/v1/${path}`;
				await expect(bridgeFetch(url)).rejects.toThrow(TypeError);
				await expect(bridgeFetch(new URL(url))).rejects.toThrow(TypeError);
				// A static message: the URL is never echoed.
				await expect(bridgeFetch(new Request(url))).rejects.toThrow(
					/^DB_BACKEND=bridge: the REST path leaves BRIDGE_URL$/,
				);
			}
			expect(base.calls).toStrictEqual([]);
		}
		// Nothing was sent, so the timing branch logged nothing either.
		expect(info).not.toHaveBeenCalled();
	});

	// The same post-condition rejects no legitimate target, whatever the
	// BRIDGE_URL spelling.
	it.each([
		["https://BRIDGE.Example.COM/sb12", "https://bridge.example.com/sb12"],
		["https://bridge.example.com:443/sb12", "https://bridge.example.com/sb12"],
		["https://bridge.example.com/sb12/", "https://bridge.example.com/sb12"],
		["https://bridge.example.com/sb12", "https://bridge.example.com/sb12"],
		["https://bridge.example.com", "https://bridge.example.com"],
		["http://127.0.0.1:54329", "http://127.0.0.1:54329"],
		["http://[::1]:8080", "http://[::1]:8080"],
		["HTTP://LOCALHOST:3000/sb12/", "http://localhost:3000/sb12"],
	])("BRIDGE_URL %s: every legitimate target still goes to %s/rest/v1", async (bridgeUrl, bridgeBase) => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv({ BRIDGE_URL: bridgeUrl }) },
		);
		const suffixes = [
			"",
			"?select=id",
			"?",
			"/",
			`/contacts?select=id&id=eq.${WS}`,
			`/contacts?phone_e164=eq.${encodeURIComponent(FICTIONAL_PHONE)}&name=ilike.*a%20b%2Cc*`,
			"/rpc/claim_next_outbox_job",
		];
		for (const suffix of suffixes) {
			await bridgeFetch(`${SUPABASE_URL}/rest/v1${suffix}`, {
				headers: {
					apikey: SERVICE_KEY,
					Authorization: `Bearer ${SERVICE_KEY}`,
				},
			});
		}
		expect(base.calls.map((call) => call.input)).toStrictEqual(
			suffixes.map((suffix) => `${bridgeBase}/rest/v1${suffix}`),
		);
		for (const call of base.calls) {
			expect(call.headers.apikey).toBeUndefined();
			// Exactly one Authorization value: the bridge JWT.
			expect(call.headers.authorization).not.toContain(",");
			verifyBridgeBearer(call.headers.authorization);
		}
	});
});

describe("bridge mode: every other URL passes through untouched", () => {
	const passthrough = [
		`${SUPABASE_URL}/auth/v1/admin/users/${USER}`,
		`${SUPABASE_URL}/auth/v1/admin/logout?scope=global`,
		`${SUPABASE_URL}/storage/v1/object/list/media`,
		`${SUPABASE_URL}/storage/v1/object/media/rest/v1/file.png`,
		`${SUPABASE_URL}/realtime/v1/api/broadcast`,
		`${SUPABASE_URL}/functions/v1/hello`,
		`${SUPABASE_URL}/rest/v10/workspaces`,
		`${SUPABASE_URL}/rest/v1x/workspaces`,
		"http://abcdefghijklmnop.supabase.co/rest/v1/workspaces",
		"https://abcdefghijklmnop.supabase.co.evil.example/rest/v1/workspaces",
		"https://graph.facebook.com/v23.0/me?fields=id",
		// Dot segments are resolved before the decision (WHATWG), so these leave
		// /rest/v1: `/rest/auth/v1/...`, `/auth/v1/...`, `/storage/v1/...`.
		`${SUPABASE_URL}/rest/v1/../auth/v1/admin/users/${USER}`,
		`${SUPABASE_URL}/rest/v1/../../auth/v1/admin/users/${USER}`,
		`${SUPABASE_URL}/rest/v1/%2e%2e/%2E%2e/auth/v1/admin/users/${USER}`,
		`${SUPABASE_URL}/rest/v1/../../../../storage/v1/object/list/media`,
		// Not /rest/v1 after normalisation: paths are case-sensitive, %2F is
		// not a separator, and only one trailing dot of the host is dropped.
		`${SUPABASE_URL}/REST/V1/workspaces`,
		`${SUPABASE_URL}/rest%2Fv1/workspaces`,
		"https://abcdefghijklmnop.supabase.co../rest/v1/workspaces",
	];

	it.each(
		passthrough,
	)("%s: same input and init objects, headers intact", async (url) => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const init = {
			method: "POST",
			headers: new Headers({
				apikey: SERVICE_KEY,
				Authorization: `Bearer ${SERVICE_KEY}`,
			}),
			body: "{}",
		};
		await bridgeFetch(url, init);
		expect(base.mock).toHaveBeenCalledTimes(1);
		expect(base.mock.mock.calls[0][0]).toBe(url);
		expect(base.mock.mock.calls[0][1]).toBe(init);
		expect(base.calls[0].headers.apikey).toBe(SERVICE_KEY);
		expect(base.calls[0].headers.authorization).toBe(`Bearer ${SERVICE_KEY}`);
	});

	it("URL and Request inputs pass through as the same objects", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const url = new URL(`${SUPABASE_URL}/storage/v1/object/list/media`);
		const request = new Request(`${SUPABASE_URL}/auth/v1/admin/users/${USER}`, {
			headers: { apikey: SERVICE_KEY },
		});
		await bridgeFetch(url);
		await bridgeFetch(request);
		expect(base.mock.mock.calls[0][0]).toBe(url);
		expect(base.mock.mock.calls[0][1]).toBeUndefined();
		expect(base.mock.mock.calls[1][0]).toBe(request);
		expect(base.calls[1].headers.apikey).toBe(SERVICE_KEY);
	});
	it("dot segments that leave /rest/v1: URL and Request inputs pass through as the same objects too", async () => {
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const url = new URL(
			`${SUPABASE_URL}/rest/v1/../../auth/v1/admin/users/${USER}`,
		);
		const request = new Request(
			`${SUPABASE_URL}/rest/v1/%2e%2e/%2e%2e/storage/v1/object/list/media`,
			{ headers: { apikey: SERVICE_KEY } },
		);
		await bridgeFetch(url);
		await bridgeFetch(request);
		expect(base.mock.mock.calls[0][0]).toBe(url);
		expect(base.mock.mock.calls[1][0]).toBe(request);
		expect(base.calls.map((call) => call.url)).toStrictEqual([
			`${SUPABASE_URL}/auth/v1/admin/users/${USER}`,
			`${SUPABASE_URL}/storage/v1/object/list/media`,
		]);
		expect(base.calls[1].headers.apikey).toBe(SERVICE_KEY);
	});

	// urlOf, like fetch, stringifies anything but a Request ("[object Object]"),
	// so a plain { url } object never matches and gets no bridge token.
	it("a Request-like object that is not a Request: same input and init objects", async () => {
		const base = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) =>
				new Response("[]", { status: 200 }),
		);
		const bridgeFetch = createDbBackendFetch(
			base as unknown as typeof fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		const input = { url: `${SUPABASE_URL}/rest/v1/contacts` };
		const supabaseHeaders = () => ({
			apikey: SERVICE_KEY,
			Authorization: `Bearer ${SERVICE_KEY}`,
		});
		const init: RequestInit = { headers: supabaseHeaders() };
		await bridgeFetch(input as unknown as RequestInfo, init);
		expect(base).toHaveBeenCalledTimes(1);
		const [call] = base.mock.calls;
		expect(call).toHaveLength(2);
		expect(call[0]).toBe(input);
		expect(call[1]).toBe(init);
		// The init is not touched: still the Supabase key, no bridge JWT.
		expect(init).toStrictEqual({ headers: supabaseHeaders() });
	});
});

describe("bridge mode: a redirect from the bridge is an error (real fetch, local servers)", () => {
	type Hit = {
		readonly url: string;
		readonly authorization: string | undefined;
	};
	const listen = async (
		respond: (url: string, res: ServerResponse) => void,
	) => {
		const hits: Hit[] = [];
		const server = createServer(async (req, res) => {
			for await (const _chunk of req) {
				// drain the body
			}
			hits.push({
				url: req.url ?? "",
				authorization: req.headers.authorization,
			});
			respond(req.url ?? "", res);
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const { port } = server.address() as AddressInfo;
		return { server, hits, origin: `http://127.0.0.1:${port}` };
	};
	let other: Awaited<ReturnType<typeof listen>>;
	let bridge: Awaited<ReturnType<typeof listen>>;

	beforeAll(async () => {
		other = await listen((_url, res) => {
			res.end("[]");
		});
		bridge = await listen((url, res) => {
			if (url.startsWith("/sb12/rest/v1/cross")) {
				res.writeHead(307, { location: `${other.origin}/steal` }).end();
			} else if (url.startsWith("/sb12/rest/v1/same")) {
				res.writeHead(301, { location: "/sb12/rest/v1/landed" }).end();
			} else {
				res.end("[]");
			}
		});
	});

	afterAll(async () => {
		await Promise.all(
			[other, bridge].map(
				({ server }) =>
					new Promise((resolve) => {
						server.close(resolve);
					}),
			),
		);
	});

	it.each([
		[
			"307 to another origin (POST with a body)",
			"cross",
			{ method: "POST", body: JSON.stringify({ phone_e164: FICTIONAL_PHONE }) },
		],
		["301 on the bridge origin (GET)", "same", { method: "GET" }],
	])("%s: rejects, and no second request is sent", async (_label, path, init) => {
		const bridgeFetch = createDbBackendFetch(
			fetch,
			{ role: "service_role" },
			{ env: bridgeEnv({ BRIDGE_URL: `${bridge.origin}/sb12` }) },
		);
		bridge.hits.length = 0;
		other.hits.length = 0;
		const outcome = await bridgeFetch(
			`${SUPABASE_URL}/rest/v1/${path}?select=id`,
			{
				...init,
				headers: {
					apikey: SERVICE_KEY,
					Authorization: `Bearer ${SERVICE_KEY}`,
					"content-type": "application/json",
				},
			},
		).then(
			(response) => response.status,
			(error: unknown) => error,
		);
		expect(outcome).toBeInstanceOf(TypeError);
		expect(String((outcome as { cause?: unknown }).cause)).toMatch(/redirect/i);
		expect(bridge.hits.map((hit) => hit.url)).toStrictEqual([
			`/sb12/rest/v1/${path}?select=id`,
		]);
		verifyBridgeBearer(bridge.hits[0].authorization);
		expect(other.hits).toStrictEqual([]);
	});
});

describe("bridge mode through real supabase-js", () => {
	const ops = async (fetchImpl: typeof fetch) => {
		const client = createClient(SUPABASE_URL, SERVICE_KEY, {
			global: { fetch: fetchImpl },
		});
		await client
			.from("conversations")
			.select("id, contact:contacts(id)")
			.eq("workspace_id", WS)
			.limit(5);
		await client
			.from("contacts")
			.upsert(
				{ workspace_id: WS, phone_e164: FICTIONAL_PHONE },
				{ onConflict: "workspace_id,phone_e164" },
			);
		await client.rpc("claim_next_outbox_job", { p_workspace_id: WS });
		await client.auth.admin.getUserById(USER);
		await client.storage.from("media").list("synthetic");
		await client.functions.invoke("hello", { body: { ping: 1 } });
	};

	it("REST goes to the bridge; auth, storage and functions requests are byte-identical to supabase mode", async () => {
		const supabaseMode = recordingFetch();
		await ops(
			createDbBackendFetch(
				supabaseMode.fetch,
				{ role: "service_role" },
				{ env: {} },
			),
		);
		const bridgeMode = recordingFetch();
		await ops(
			createDbBackendFetch(
				bridgeMode.fetch,
				{ role: "service_role" },
				{ env: bridgeEnv() },
			),
		);

		expect(
			bridgeMode.calls.map((call) => call.url.split("?")[0]),
		).toStrictEqual([
			`${BRIDGE_REST}/conversations`,
			`${BRIDGE_REST}/contacts`,
			`${BRIDGE_REST}/rpc/claim_next_outbox_job`,
			`${SUPABASE_URL}/auth/v1/admin/users/${USER}`,
			`${SUPABASE_URL}/storage/v1/object/list/media`,
			`${SUPABASE_URL}/functions/v1/hello`,
		]);
		const strip = ({ input: _input, init: _init, ...rest }: Recorded) => rest;
		for (const [index, call] of bridgeMode.calls.entries()) {
			const before = supabaseMode.calls[index];
			if (index < 3) {
				expect(call.url).toBe(
					before.url.replace(`${SUPABASE_URL}/rest/v1`, BRIDGE_REST),
				);
				expect(call.method).toBe(before.method);
				expect(call.body).toBe(before.body);
				expect(before.headers.apikey).toBe(SERVICE_KEY);
				expect(call.headers.apikey).toBeUndefined();
				const { authorization: _bridgeAuth, ...bridgeRest } = call.headers;
				const {
					authorization: _supabaseAuth,
					apikey: _apikey,
					...supabaseRest
				} = before.headers;
				expect(bridgeRest).toStrictEqual(supabaseRest);
				expect(verifyBridgeBearer(call.headers.authorization).claims.role).toBe(
					"service_role",
				);
			} else {
				expect(strip(call)).toStrictEqual(strip(before));
				expect(call.headers.apikey).toBe(SERVICE_KEY);
				expect(call.headers.authorization).toBe(`Bearer ${SERVICE_KEY}`);
			}
		}
	});
});

describe("DB_BRIDGE_TIMING=log", () => {
	const lines = (spy: { mock: { calls: unknown[][] } }) =>
		spy.mock.calls
			.filter((args) => args[0] === "[db-bridge-timing]")
			.map((args) => JSON.parse(String(args[1])));

	it("one line per bridge call: method, path without query, status, client ms, Server-Timing total", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
		const base = recordingFetch((url) =>
			url.includes("/conversations")
				? new Response("[]", {
						status: 200,
						headers: {
							"server-timing":
								"jwt;dur=0.3, parse;dur=0.1, plan;dur=0.2, transaction;dur=2.4, response;dur=0.3",
						},
					})
				: new Response(null, { status: 204 }),
		);
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{
				env: bridgeEnv({ DB_BRIDGE_TIMING: "log" }),
			},
		);
		await bridgeFetch(
			`${SUPABASE_URL}/rest/v1/conversations?phone_e164=eq.${encodeURIComponent(FICTIONAL_PHONE)}`,
		);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/messages?id=eq.${WS}`, {
			method: "delete",
		});
		await bridgeFetch(`${SUPABASE_URL}/auth/v1/admin/users/${USER}`);
		const logged = lines(info);
		expect(logged).toHaveLength(2);
		expect(logged[0]).toMatchObject({
			method: "GET",
			path: "/rest/v1/conversations",
			status: 200,
			server_ms: 3.3,
		});
		expect(logged[1]).toMatchObject({
			method: "DELETE",
			path: "/rest/v1/messages",
			status: 204,
			server_ms: null,
		});
		for (const line of logged) {
			expect(Object.keys(line).sort()).toStrictEqual([
				"client_ms",
				"method",
				"path",
				"server_ms",
				"status",
			]);
			expect(typeof line.client_ms).toBe("number");
			expect(line.client_ms).toBeGreaterThanOrEqual(0);
		}
		const output = JSON.stringify(info.mock.calls);
		expect(output).not.toContain("5550100042");
		expect(output).not.toContain(WS);
		expect(output).not.toContain("?");
	});

	it("a failing call logs status error and rethrows the same error", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
		const failure = new TypeError("fetch failed");
		const base = vi.fn(async () => {
			throw failure;
		}) as unknown as typeof fetch;
		const bridgeFetch = createDbBackendFetch(
			base,
			{ role: "service_role" },
			{
				env: bridgeEnv({ DB_BRIDGE_TIMING: "log" }),
			},
		);
		await expect(
			bridgeFetch(`${SUPABASE_URL}/rest/v1/workspaces?select=id`),
		).rejects.toBe(failure);
		expect(lines(info)).toMatchObject([
			{
				method: "GET",
				path: "/rest/v1/workspaces",
				status: "error",
				server_ms: null,
			},
		]);
	});

	it("is off by default", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
		const base = recordingFetch();
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{ env: bridgeEnv() },
		);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/workspaces?select=id`);
		expect(info).not.toHaveBeenCalled();
	});
});

describe("secrets never reach logs or error messages", () => {
	it("config errors, bridge calls, passthrough calls and failures", async () => {
		const methods = ["log", "info", "warn", "error", "debug", "trace"] as const;
		const spies = methods.map((method) =>
			vi.spyOn(console, method).mockImplementation(() => undefined),
		);
		const messages: string[] = [];
		const capture = (fn: () => unknown) => {
			try {
				fn();
			} catch (error) {
				messages.push(
					String((error as Error).message),
					String((error as Error).stack),
				);
			}
		};
		capture(() =>
			createDbBackendFetch(
				fetch,
				{ role: "service_role" },
				{ env: bridgeEnv({ BRIDGE_JWT_SECRET: SECRET.slice(0, 20) }) },
			),
		);
		capture(() =>
			createDbBackendFetch(
				fetch,
				{ role: "service_role" },
				{
					env: bridgeEnv({
						BRIDGE_URL: `https://ops:${SECRET}@bridge.example.com`,
					}),
				},
			),
		);
		capture(() =>
			createDbBackendFetch(
				fetch,
				{ role: "authenticated", sub: SECRET } as never,
				{ env: bridgeEnv() },
			),
		);
		capture(() =>
			createDbBackendFetch(fetch, { role: SECRET } as never, {
				env: bridgeEnv(),
			}),
		);
		expect(messages).toHaveLength(8);

		const base = recordingFetch((url) =>
			url.includes("/fails")
				? Promise.reject(new TypeError("fetch failed"))
				: new Response("[]", { status: 200 }),
		);
		const bridgeFetch = createDbBackendFetch(
			base.fetch,
			{ role: "service_role" },
			{
				env: bridgeEnv({ DB_BRIDGE_TIMING: "log" }),
			},
		);
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/workspaces?select=id`, {
			headers: { apikey: SERVICE_KEY },
		});
		await bridgeFetch(`${SUPABASE_URL}/auth/v1/admin/users/${USER}`, {
			headers: { apikey: SERVICE_KEY },
		});
		await bridgeFetch(`${SUPABASE_URL}/rest/v1/fails`).catch((error: Error) => {
			messages.push(error.message, String(error.stack));
		});

		const bearer = base.calls[0].headers.authorization.slice("Bearer ".length);
		const printed = JSON.stringify(spies.map((spy) => spy.mock.calls));
		for (const text of [printed, ...messages]) {
			expect(text).not.toContain(SECRET);
			expect(text).not.toContain(SECRET.slice(0, 20));
			expect(text).not.toContain(SERVICE_KEY);
			expect(text).not.toContain(bearer);
			expect(text).not.toContain(bearer.split(".")[2]);
		}
	});
});
