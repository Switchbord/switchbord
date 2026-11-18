// BORD-1108 (DATA P3): the real admin client in DB_BACKEND=bridge mode, through
// an in-test prefix proxy (`/sb12/rest/v1/*` → PostgREST root, like the bridge's
// nginx) to the T1 harness PostgREST. Reads and writes must equal the direct
// PostgREST results, and the proxy must never see the Supabase key: only a
// service_role bridge JWT.
//
// Upstream: PG_TEST_BRIDGE_REST_URL when set (a PostgREST configured like the
// bridge: jwt-aud=sb12-bridge, anonymous access off, Server-Timing on), else
// the harness PostgREST (no jwt-aud; it accepts the bridge token's aud claim).
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const BASE_PATH = "/sb12";
const REST_PREFIX = `${BASE_PATH}/rest/v1`;
// Never resolvable (.invalid is reserved): a REST call that leaked to
// "Supabase" would fail loudly instead of reaching a real project.
const UNUSED_SUPABASE_URL = "https://supabase-must-not-be-called.invalid";
const SENTINEL_SUPABASE_KEY = "pg-test-supabase-key-must-not-reach-the-bridge";

const localUrl = (name: string): URL => {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new Error(
			`${name} is not set: start supabase/verification/pg-harness/up.sh and load its env file`,
		);
	}
	const url = new URL(value);
	if (!LOCAL_HOSTS.has(url.hostname)) {
		throw new Error(`refusing a non-local ${name} (host ${url.hostname})`);
	}
	return url;
};

const bridgeConfigured = Boolean(process.env.PG_TEST_BRIDGE_REST_URL?.trim());
const upstream = localUrl(
	bridgeConfigured ? "PG_TEST_BRIDGE_REST_URL" : "PG_TEST_REST_URL",
);
const jwtSecret = process.env.PG_TEST_JWT_SECRET ?? "";

type Seen = {
	readonly method: string;
	readonly path: string;
	readonly apikey: boolean;
	readonly authorization: string | undefined;
	readonly rawHeaders: string;
};
const seen: Seen[] = [];

/** Prefix proxy: `${REST_PREFIX}/<path>?<query>` → `<upstream>/<path>?<query>`, byte-exact. */
const startProxy = async (): Promise<Server> => {
	const server = createServer((req, res) => {
		const raw = req.url ?? "/";
		const path = raw.split("?")[0];
		if (path !== REST_PREFIX && !path.startsWith(`${REST_PREFIX}/`)) {
			res.writeHead(404).end();
			return;
		}
		seen.push({
			method: req.method ?? "GET",
			path,
			apikey: req.headers.apikey !== undefined,
			authorization: req.headers.authorization,
			rawHeaders: JSON.stringify(req.rawHeaders),
		});
		const rest = raw.slice(REST_PREFIX.length);
		const forward = httpRequest(
			{
				hostname: upstream.hostname,
				port: upstream.port,
				method: req.method,
				path: rest.startsWith("/") ? rest : `/${rest}`,
				headers: { ...req.headers, host: upstream.host },
			},
			(upstreamRes) => {
				res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
				upstreamRes.pipe(res);
			},
		);
		forward.on("error", () => res.writeHead(502).end());
		req.pipe(forward);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return server;
};

const pool = createPool(4);
const seeded: SeededWorkspace[] = [];
let proxy: Server;
let admin: Awaited<
	ReturnType<typeof import("../src/admin-client")["createAdminClient"]>
>;
const direct = createRestClient("service_role");
const info = vi.spyOn(console, "info");

beforeAll(async () => {
	expect(jwtSecret.length).toBeGreaterThanOrEqual(32);
	proxy = await startProxy();
	const { port } = proxy.address() as AddressInfo;
	vi.stubEnv("DB_BACKEND", "bridge");
	vi.stubEnv("BRIDGE_URL", `http://127.0.0.1:${port}${BASE_PATH}/`);
	vi.stubEnv("BRIDGE_JWT_SECRET", jwtSecret);
	vi.stubEnv("DB_BRIDGE_TIMING", "log");
	vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", UNUSED_SUPABASE_URL);
	vi.stubEnv("SUPABASE_SECRET_KEY", SENTINEL_SUPABASE_KEY);
	vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SENTINEL_SUPABASE_KEY);
	const { createAdminClient } = await import("../src/admin-client");
	admin = createAdminClient();
});

afterAll(async () => {
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
	await new Promise((resolve) => proxy?.close(resolve));
	vi.unstubAllEnvs();
	info.mockRestore();
});

const outcome = (result: {
	data: unknown;
	error: { code?: string; message?: string } | null;
	status: number;
	count?: number | null;
}) => ({
	data: result.data,
	error: result.error
		? { code: result.error.code, message: result.error.message }
		: null,
	status: result.status,
	count: result.count ?? null,
});

const fictionalPhone = () =>
	`+15550100${String(Math.floor(Math.random() * 1000)).padStart(3, "0")}`;

describe("admin client with DB_BACKEND=bridge (real supabase-js → prefix proxy → PostgREST)", () => {
	it("reads equal the direct PostgREST results (embeds, single, count, errors)", async () => {
		const ws = await seedWorkspace(pool);
		seeded.push(ws);
		const reads = [
			(c: typeof direct) =>
				c
					.from("conversations")
					.select("id, workspace_id, status, contact:contacts(id, phone_e164)")
					.eq("workspace_id", ws.workspaceId)
					.order("created_at", { ascending: true }),
			(c: typeof direct) =>
				c
					.from("workspaces")
					.select("id, slug, name")
					.eq("id", ws.workspaceId)
					.single(),
			(c: typeof direct) =>
				c
					.from("contacts")
					.select("id", { count: "exact", head: true })
					.eq("workspace_id", ws.workspaceId),
			(c: typeof direct) =>
				c.from("workspaces").select("id").eq("id", randomUUID()).single(),
			(c: typeof direct) =>
				c.from("conversations").select("not_a_column").limit(1),
		];
		for (const [index, read] of reads.entries()) {
			const viaBridge = outcome(await read(admin as unknown as typeof direct));
			const viaDirect = outcome(await read(direct));
			expect(viaBridge, `read #${index}`).toStrictEqual(viaDirect);
		}
		const first = outcome(await reads[0](admin as unknown as typeof direct));
		expect(first.status).toBe(200);
		expect(first.data).toHaveLength(1);
		expect(outcome(await reads[3](direct)).error?.code).toBe("PGRST116");
	});

	it("writes through the bridge are what the database and the direct client see", async () => {
		const ws = await seedWorkspace(pool);
		seeded.push(ws);
		const phone = fictionalPhone();
		const inserted = await admin
			.from("contacts")
			.insert({
				workspace_id: ws.workspaceId,
				phone_e164: phone,
				name: "Bridge Insert",
			})
			.select("id, workspace_id, phone_e164, name")
			.single();
		expect(inserted.error).toBeNull();
		const contactId = inserted.data?.id as string;
		const readBack = await direct
			.from("contacts")
			.select("id, workspace_id, phone_e164, name")
			.eq("id", contactId)
			.single();
		expect(readBack.data).toStrictEqual(inserted.data);

		const updated = await admin
			.from("contacts")
			.update({ name: "Bridge Update" })
			.eq("id", contactId)
			.select("name");
		expect(updated.error).toBeNull();
		expect(updated.data).toStrictEqual([{ name: "Bridge Update" }]);
		const upserted = await admin
			.from("contacts")
			.upsert(
				{
					workspace_id: ws.workspaceId,
					phone_e164: phone,
					name: "Bridge Upsert",
				},
				{ onConflict: "workspace_id,phone_e164" },
			)
			.select("id, name")
			.single();
		expect(upserted.data).toStrictEqual({
			id: contactId,
			name: "Bridge Upsert",
		});
		const row = await pool.query<{ name: string }>(
			"select name from public.contacts where id = $1",
			[contactId],
		);
		expect(row.rows).toStrictEqual([{ name: "Bridge Upsert" }]);

		// Written directly, read through the bridge.
		const directPhone = fictionalPhone().replace("+15550100", "+15550101");
		const directInsert = await direct
			.from("contacts")
			.insert({
				workspace_id: ws.workspaceId,
				phone_e164: directPhone,
				name: "Direct Insert",
			})
			.select("id, phone_e164, name")
			.single();
		const viaBridge = await admin
			.from("contacts")
			.select("id, phone_e164, name")
			.eq("id", directInsert.data?.id as string)
			.single();
		expect(viaBridge.data).toStrictEqual(directInsert.data);

		const deleted = await admin.from("contacts").delete().eq("id", contactId);
		expect(deleted.error).toBeNull();
		expect(deleted.status).toBe(204);
		const gone = await direct.from("contacts").select("id").eq("id", contactId);
		expect(gone.data).toStrictEqual([]);
	});

	it("RPCs equal the direct results", async () => {
		const ws = await seedWorkspace(pool);
		seeded.push(ws);
		const viaBridge = outcome(
			await admin.rpc(
				"claim_next_outbox_job" as never,
				{ p_workspace_id: ws.workspaceId } as never,
			),
		);
		const viaDirect = outcome(
			await direct.rpc(
				"claim_next_outbox_job" as never,
				{ p_workspace_id: ws.workspaceId } as never,
			),
		);
		expect(viaBridge).toStrictEqual(viaDirect);
		expect(viaBridge.error).toBeNull();
	});

	it("the proxy saw only bridge JWTs: no apikey, no Supabase key, role service_role", () => {
		// 6 reads + 5 writes + 1 RPC: exactly one proxied request per bridge call.
		expect(seen).toHaveLength(12);
		for (const request of seen) {
			expect(request.path.startsWith(`${REST_PREFIX}/`)).toBe(true);
			expect(request.apikey).toBe(false);
			expect(request.rawHeaders).not.toContain(SENTINEL_SUPABASE_KEY);
			const token = (request.authorization ?? "").replace(/^Bearer /, "");
			const [header, payload, signature] = token.split(".");
			const expected = createHmac("sha256", jwtSecret)
				.update(`${header}.${payload}`)
				.digest();
			const actual = Buffer.from(signature ?? "", "base64url");
			expect(
				actual.length === expected.length && timingSafeEqual(actual, expected),
			).toBe(true);
			const claims = JSON.parse(
				Buffer.from(payload, "base64url").toString("utf8"),
			);
			expect(claims).toMatchObject({
				iss: "sb12-app",
				aud: "sb12-bridge",
				role: "service_role",
			});
			expect(claims.sub).toBeUndefined();
			expect(claims.exp - claims.iat).toBe(300);
		}
	});

	it("DB_BRIDGE_TIMING=log wrote one line per bridge call, without query strings", () => {
		const lines = info.mock.calls
			.filter((args) => args[0] === "[db-bridge-timing]")
			.map((args) => JSON.parse(String(args[1])));
		expect(lines).toHaveLength(seen.length);
		for (const [index, line] of lines.entries()) {
			expect(line.path).toBe(seen[index].path.slice(BASE_PATH.length));
			expect(line.method).toBe(seen[index].method);
			expect(typeof line.status).toBe("number");
			expect(line.client_ms).toBeGreaterThanOrEqual(0);
			// The harness PostgREST has Server-Timing off; the bridge-configured one
			// sends it on successful responses (not on 4xx errors).
			if (!bridgeConfigured) expect(line.server_ms).toBeNull();
			else if (line.status < 300)
				expect(line.server_ms).toBeGreaterThanOrEqual(0);
		}
		if (bridgeConfigured) {
			expect(lines.filter((line) => line.server_ms !== null).length).toBe(
				lines.filter((line) => line.status < 300).length,
			);
		}
		expect(JSON.stringify(info.mock.calls)).not.toContain("?");
		expect(JSON.stringify(info.mock.calls)).not.toContain("+1555");
	});
});
