// INBOX_PREVIEW_EMBED against real Postgres and the real PostgREST: the
// embedded `messages!messages_conversation_id_fkey(...)` read with
// `messages.order` / `messages.limit` resolves, returns each conversation's
// newest row (also for a 1,500-message thread), and hydrates the same list as
// the per-conversation reads, directly and through the real admin client in
// DB_BACKEND=bridge mode (prefix proxy like the bridge's nginx, as in
// bridge-client.pg-test.ts). All ids, numbers and names are synthetic
// (+1 555 01xx fictional range).
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Conversation } from "@repo/domain";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	listConversationsFromSupabase,
	resetListPreviewEmbedFallbackWarningForTests,
} from "../src/adapters/conversations";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const PAGE = 250;
const BASE_PATH = "/sb12";
const REST_PREFIX = `${BASE_PATH}/rest/v1`;
// Never resolvable: a REST call that skipped the bridge fails loudly.
const UNUSED_SUPABASE_URL = "https://supabase-must-not-be-called.invalid";

const pool = createPool(5);
const rest = createRestClient("service_role");
let ws: SeededWorkspace;
let proxy: Server;
let proxiedRequests = 0;
let perConversation: Conversation[];

/** `${REST_PREFIX}/<path>?<query>` → harness PostgREST `/<path>?<query>`. */
const startProxy = async (): Promise<Server> => {
	const upstream = new URL(process.env.PG_TEST_REST_URL ?? "");
	const server = createServer((req, res) => {
		const raw = req.url ?? "/";
		if (!raw.startsWith(`${REST_PREFIX}/`)) {
			res.writeHead(404).end();
			return;
		}
		proxiedRequests += 1;
		const forward = httpRequest(
			{
				hostname: upstream.hostname,
				port: upstream.port,
				method: req.method,
				path: raw.slice(REST_PREFIX.length),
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

const withPreviewEmbed = async <T>(
	value: string,
	run: () => Promise<T>,
): Promise<T> => {
	const previous = process.env.INBOX_PREVIEW_EMBED;
	process.env.INBOX_PREVIEW_EMBED = value;
	try {
		return await run();
	} finally {
		if (previous === undefined) delete process.env.INBOX_PREVIEW_EMBED;
		else process.env.INBOX_PREVIEW_EMBED = previous;
	}
};

const fallbackWarnings = (warn: { mock: { calls: unknown[][] } }) =>
	warn.mock.calls.filter((call) =>
		String(call[0]).includes("[inbox-preview-embed]"),
	);

beforeAll(async () => {
	ws = await seedWorkspace(pool);
	// 249 more conversations (250 with the seeded one), each with its own
	// contact; every 10th has no message, the others 1-3.
	await pool.query(
		`with contacts as (
		   insert into public.contacts (workspace_id, phone_e164)
		   select $1, '+1555011' || lpad(n::text, 4, '0') from generate_series(1, 249) as n
		   returning id
		 )
		 insert into public.conversations (workspace_id, channel_id, contact_id, last_message_at)
		 select $1, $2, id, timestamptz '2026-11-20 09:00:00+00' - (row_number() over ()) * interval '1 minute'
		   from contacts`,
		[ws.workspaceId, ws.channelId],
	);
	await pool.query(
		`insert into public.messages
		   (workspace_id, conversation_id, channel_id, contact_id, direction, status, body, payload, created_at, updated_at)
		 select c.workspace_id, c.id, c.channel_id, c.contact_id,
		        (case when m % 2 = 0 then 'inbound' else 'outbound' end)::public.message_direction,
		        'delivered', 'message ' || m, '{}'::jsonb,
		        c.last_message_at - (3 - m) * interval '1 second',
		        c.last_message_at - (3 - m) * interval '1 second'
		   from (select *, row_number() over (order by id) as k
		           from public.conversations where workspace_id = $1 and id <> $2) as c
		   cross join generate_series(0, 2) as m
		  where c.k % 10 <> 0 and m <= c.k % 3`,
		[ws.workspaceId, ws.conversationId],
	);
	// One long thread: its preview is its newest row.
	await pool.query(
		`insert into public.messages
		   (workspace_id, conversation_id, channel_id, contact_id, direction, status, body, payload, created_at, updated_at)
		 select $1, $2, $3, $4, 'inbound', 'delivered', 'long ' || n, '{}'::jsonb,
		        timestamptz '2026-11-21 00:00:00+00' + n * interval '1 second',
		        timestamptz '2026-11-21 00:00:00+00' + n * interval '1 second'
		   from generate_series(0, 1499) as n`,
		[ws.workspaceId, ws.conversationId, ws.channelId, ws.contactId],
	);
	perConversation = await withPreviewEmbed("", () =>
		listConversationsFromSupabase(rest, PAGE, 0, ws.workspaceId),
	);
}, 120_000);

afterAll(async () => {
	if (ws) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
	await new Promise((resolve) => (proxy ? proxy.close(resolve) : resolve(0)));
	vi.unstubAllEnvs();
}, 120_000);

describe("INBOX_PREVIEW_EMBED (real PostgREST)", () => {
	it("hydrates the same 250-row list as the per-conversation reads", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		resetListPreviewEmbedFallbackWarningForTests();

		const embedded = await withPreviewEmbed("1", () =>
			listConversationsFromSupabase(rest, PAGE, 0, ws.workspaceId),
		);

		expect(perConversation).toHaveLength(PAGE);
		expect(embedded).toEqual(perConversation);
		expect(
			embedded
				.find((conversation) => conversation.id === ws.conversationId)
				?.messages.map((message) => message.body),
		).toEqual(["long 1499"]);
		expect(
			embedded.filter((conversation) => conversation.messages.length === 0)
				.length,
		).toBeGreaterThan(0);
		// The embedded read resolved: no fallback to per-conversation reads.
		expect(fallbackWarnings(warn)).toEqual([]);
		warn.mockRestore();
	});

	it("serves the same list through DB_BACKEND=bridge", async () => {
		const jwtSecret = process.env.PG_TEST_JWT_SECRET ?? "";
		expect(jwtSecret.length).toBeGreaterThanOrEqual(32);
		proxy = await startProxy();
		const { port } = proxy.address() as AddressInfo;
		vi.stubEnv("DB_BACKEND", "bridge");
		vi.stubEnv("BRIDGE_URL", `http://127.0.0.1:${port}${BASE_PATH}/`);
		vi.stubEnv("BRIDGE_JWT_SECRET", jwtSecret);
		vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", UNUSED_SUPABASE_URL);
		vi.stubEnv("SUPABASE_SECRET_KEY", "pg-test-key-never-sent");
		vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "pg-test-key-never-sent");
		const { createAdminClient } = await import("../src/admin-client");
		const admin = createAdminClient();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		resetListPreviewEmbedFallbackWarningForTests();

		const viaBridge = await withPreviewEmbed("1", () =>
			listConversationsFromSupabase(admin, PAGE, 0, ws.workspaceId),
		);

		expect(viaBridge).toEqual(perConversation);
		expect(fallbackWarnings(warn)).toEqual([]);
		// The whole list went through the bridge: 2 embedded preview reads
		// (200 + 50) instead of 250 per-conversation reads.
		expect(proxiedRequests).toBeGreaterThan(0);
		expect(proxiedRequests).toBeLessThan(30);
		warn.mockRestore();
	});
});
