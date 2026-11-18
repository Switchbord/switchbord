/**
 * BORD-1108 (DATA P3): createAdminClient and DB_BACKEND.
 *
 * Flag unset: the client gets `instrumentedSupabaseFetch` itself (the same
 * function object as before this change) and sends byte-identical requests
 * to a client built exactly like the previous factory. Bridge mode: only
 * /rest/v1 moves to BRIDGE_URL; auth.admin, storage, functions and realtime
 * broadcast requests are unchanged; the T2 request-scope counters still count.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@supabase/supabase-js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@supabase/supabase-js")>();
	return { ...actual, createClient: vi.fn(actual.createClient) };
});

const SUPABASE_URL = "https://abcdefghijklmnop.supabase.co";
const SERVICE_KEY = "unit-test-supabase-service-key";
const SECRET = "unit-test-bridge-hmac-key-not-used-anywhere-else";
const BRIDGE_URL = "https://abc123.execute-api.eu-south-1.amazonaws.com/sb12";
const WS = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

type Recorded = {
	readonly url: string;
	readonly method: string;
	readonly headers: Record<string, string>;
	readonly body: string | null;
};

let recorded: Recorded[] = [];

const recordingFetch = vi.fn(
	async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		recorded.push({
			url: request.url,
			method: request.method,
			headers: Object.fromEntries(request.headers),
			body: request.body ? await request.text() : null,
		});
		await new Promise((resolve) => setTimeout(resolve, 2));
		// Realtime's httpSend expects 202 Accepted from /api/broadcast.
		const status = request.url.includes("/realtime/v1/api/broadcast")
			? 202
			: 200;
		return new Response(status === 202 ? null : "[]", {
			status,
			headers: { "content-type": "application/json" },
		});
	},
);

const stubBaseEnv = () => {
	vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
	vi.stubEnv("SUPABASE_SECRET_KEY", SERVICE_KEY);
	vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
};

const stubBridgeEnv = () => {
	stubBaseEnv();
	vi.stubEnv("DB_BACKEND", "bridge");
	vi.stubEnv("BRIDGE_URL", BRIDGE_URL);
	vi.stubEnv("BRIDGE_JWT_SECRET", SECRET);
};

/** Fresh module graph: the admin client is a module-level singleton. */
const freshModules = async () => {
	vi.resetModules();
	const supabase = await import("@supabase/supabase-js");
	const requestScope = await import("./request-scope");
	const { createAdminClient } = await import("./admin-client");
	const actual = await vi.importActual<typeof import("@supabase/supabase-js")>(
		"@supabase/supabase-js",
	);
	return { supabase, requestScope, createAdminClient, actual };
};

type AnyClient = ReturnType<
	typeof import("@supabase/supabase-js").createClient
>;

/** The admin client's call shapes: REST, auth.admin, storage, functions, realtime broadcast. */
const exercise = async (client: AnyClient) => {
	await client
		.from("conversations")
		.select("id, status, contact:contacts(id)")
		.eq("workspace_id", WS)
		.order("last_message_at", { ascending: false })
		.limit(60);
	await client
		.from("messages")
		.insert({ workspace_id: WS, body: "synthetic" })
		.select("id");
	await client.from("conversations").update({ unread_count: 0 }).eq("id", WS);
	await client
		.from("contacts")
		.upsert(
			{ workspace_id: WS, phone_e164: "+15550100042" },
			{ onConflict: "workspace_id,phone_e164" },
		);
	await client.from("outbox_jobs").delete().eq("id", WS);
	await client
		.from("conversations")
		.select("id", { count: "exact", head: true })
		.eq("workspace_id", WS);
	await client.rpc("claim_next_outbox_job", { p_workspace_id: WS });
	await client.auth.admin.getUserById(USER);
	await client.storage.from("media").list("synthetic");
	await client.functions.invoke("hello", { body: { ping: 1 } });
	const channel = client.channel(`ws:${WS}:messages`, {
		config: { private: true },
	});
	await channel.httpSend("message.created", { id: WS });
	await client.removeChannel(channel);
};

const NON_REST_URLS = [
	`${SUPABASE_URL}/auth/v1/admin/users/${USER}`,
	`${SUPABASE_URL}/storage/v1/object/list/media`,
	`${SUPABASE_URL}/functions/v1/hello`,
	`${SUPABASE_URL}/realtime/v1/api/broadcast`,
];

beforeEach(() => {
	recorded = [];
	recordingFetch.mockClear();
	vi.stubGlobal("fetch", recordingFetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("DB_BACKEND unset: byte-identical to the previous factory", () => {
	it("passes instrumentedSupabaseFetch itself as global.fetch", async () => {
		stubBaseEnv();
		const previous = process.env.DB_BACKEND;
		delete process.env.DB_BACKEND;
		try {
			const { supabase, requestScope, createAdminClient } =
				await freshModules();
			createAdminClient();
			const createClient = vi.mocked(supabase.createClient);
			const [url, key, options] = createClient.mock.calls.at(-1) ?? [];
			expect(url).toBe(SUPABASE_URL);
			expect(key).toBe(SERVICE_KEY);
			expect(options).toStrictEqual({
				global: { fetch: requestScope.instrumentedSupabaseFetch },
			});
			expect(options?.global?.fetch).toBe(
				requestScope.instrumentedSupabaseFetch,
			);
		} finally {
			if (previous !== undefined) process.env.DB_BACKEND = previous;
		}
	});

	it.each([
		["unset", undefined],
		["empty", ""],
		["supabase", "supabase"],
	])("DB_BACKEND %s: every request equals the previous factory's (URL, method, headers incl. apikey/Authorization, body)", async (_label, value) => {
		stubBaseEnv();
		const previous = process.env.DB_BACKEND;
		if (value === undefined) delete process.env.DB_BACKEND;
		else process.env.DB_BACKEND = value;
		try {
			const { requestScope, createAdminClient, actual } = await freshModules();
			// Exactly the factory on origin/main 5e9e6249.
			const previousFactory = actual.createClient(SUPABASE_URL, SERVICE_KEY, {
				global: { fetch: requestScope.instrumentedSupabaseFetch },
			});
			await exercise(previousFactory as AnyClient);
			const before = recorded;
			recorded = [];
			await exercise(createAdminClient() as unknown as AnyClient);
			expect(before.length).toBe(11);
			expect(recorded).toStrictEqual(before);
			const rest = recorded.filter((call) =>
				call.url.startsWith(`${SUPABASE_URL}/rest/v1/`),
			);
			expect(rest).toHaveLength(7);
			for (const call of rest) {
				expect(call.headers.apikey).toBe(SERVICE_KEY);
				expect(call.headers.authorization).toBe(`Bearer ${SERVICE_KEY}`);
			}
		} finally {
			if (previous === undefined) delete process.env.DB_BACKEND;
			else process.env.DB_BACKEND = previous;
		}
	});
});

describe("DB_BACKEND=bridge", () => {
	it("REST goes to the bridge with a service_role bearer; every other request is unchanged", async () => {
		stubBaseEnv();
		const flagOff = await freshModules();
		await exercise(flagOff.createAdminClient() as unknown as AnyClient);
		const before = recorded;
		recorded = [];

		stubBridgeEnv();
		const { supabase, requestScope, createAdminClient } = await freshModules();
		const admin = createAdminClient();
		const options = vi.mocked(supabase.createClient).mock.calls.at(-1)?.[2];
		expect(typeof options?.global?.fetch).toBe("function");
		expect(options?.global?.fetch).not.toBe(
			requestScope.instrumentedSupabaseFetch,
		);
		await exercise(admin as unknown as AnyClient);

		expect(recorded).toHaveLength(before.length);
		for (const [index, call] of recorded.entries()) {
			const previous = before[index];
			if (previous.url.startsWith(`${SUPABASE_URL}/rest/v1/`)) {
				expect(call.url).toBe(
					previous.url.replace(
						`${SUPABASE_URL}/rest/v1/`,
						`${BRIDGE_URL}/rest/v1/`,
					),
				);
				expect(call.method).toBe(previous.method);
				expect(call.body).toBe(previous.body);
				expect(call.headers.apikey).toBeUndefined();
				const token = call.headers.authorization.replace(/^Bearer /, "");
				const [header, payload, signature] = token.split(".");
				expect(
					createHmac("sha256", SECRET)
						.update(`${header}.${payload}`)
						.digest("base64url"),
				).toBe(signature);
				expect(
					JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
				).toMatchObject({ role: "service_role", aud: "sb12-bridge" });
				const {
					apikey: _a,
					authorization: _b,
					...previousRest
				} = previous.headers;
				const { authorization: _c, ...rest } = call.headers;
				expect(rest).toStrictEqual(previousRest);
			} else {
				expect(NON_REST_URLS).toContain(call.url.split("?")[0]);
				expect(call).toStrictEqual(previous);
			}
		}
		expect(
			recorded
				.filter((call) => call.url.startsWith(SUPABASE_URL))
				.map((c) => c.url.split("?")[0]),
		).toStrictEqual(NON_REST_URLS);
	});

	it("request-scope counters (calls, waves) are the same as in supabase mode", async () => {
		const shape = async () => {
			const { requestScope, createAdminClient } = await freshModules();
			const admin = createAdminClient();
			const scope = requestScope.createRequestScope("bridge-shape");
			await requestScope.runInRequestScope(scope, async () => {
				await Promise.all([
					admin.from("conversations").select("id").eq("workspace_id", WS),
					admin.from("templates").select("id").eq("workspace_id", WS),
				]);
				await admin.rpc("claim_next_outbox_job", { p_workspace_id: WS });
				await admin.auth.admin.getUserById(USER);
			});
			return {
				calls: scope.supabaseCalls,
				waves: scope.supabaseWaves,
				busy: scope.supabaseBusyMs > 0,
			};
		};
		stubBaseEnv();
		const supabaseShape = await shape();
		stubBridgeEnv();
		const bridgeShape = await shape();
		expect(supabaseShape).toStrictEqual({ calls: 4, waves: 3, busy: true });
		expect(bridgeShape).toStrictEqual(supabaseShape);
		expect(
			recorded.filter((call) => call.url.startsWith(`${BRIDGE_URL}/rest/v1/`)),
		).toHaveLength(3);
	});

	it("misconfiguration throws at creation, on every call, and never reaches Supabase", async () => {
		stubBridgeEnv();
		vi.stubEnv("BRIDGE_JWT_SECRET", "too-short");
		const { createAdminClient } = await freshModules();
		const { DbBackendConfigError } = await import("./bridge");
		expect(() => createAdminClient()).toThrow(DbBackendConfigError);
		expect(() => createAdminClient()).toThrow(DbBackendConfigError);
		expect(recordingFetch).not.toHaveBeenCalled();
	});

	it("an unknown DB_BACKEND value throws instead of silently using Supabase", async () => {
		stubBaseEnv();
		vi.stubEnv("DB_BACKEND", "aurora");
		const { createAdminClient } = await freshModules();
		expect(() => createAdminClient()).toThrow(/DB_BACKEND/);
	});
});
