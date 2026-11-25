// BORD-1110 / ADR Q D-7 (review pr-1652 Blocker 1, checklist item 4): the
// REAL worker ingest processor (apps/worker/src/ingest/processor.ts) with the
// REAL @repo/database against the harness. A 127.0.0.1 proxy in front of the
// harness PostgREST changes routing when the adapter's first query arrives,
// i.e. after every processor lookup: WABA W's only active channel is in A at
// check time; at write time A's channel on W is inactive and V's is active.
// Storage is pinned to the verified workspace (as the api does since
// BORD-1131), so the adapter refuses the write: nothing lands in V. Synthetic
// bodies, generated ids and per-run secrets only; reserved fictional numbers.
import {
	createHash,
	createHmac,
	randomBytes,
	randomInt,
	randomUUID,
} from "node:crypto";
import {
	createServer,
	request as forwardRequest,
	type Server,
} from "node:http";
import { buildRawWebhookKey } from "@repo/queue";
import type { RawWebhookObject } from "@repo/queue/raw-store";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { IngestResult } from "../../../apps/worker/src/ingest/processor";
import { createPool, dropWorkspace, signHarnessJwt } from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const requiredEnv = (name: string): string => {
	const value = process.env[name]?.trim();
	if (!value) throw new Error(`${name} is not set: load the pg-harness env`);
	return value;
};
const REST = new URL(requiredEnv("PG_TEST_REST_URL"));
if (!["127.0.0.1", "localhost"].includes(REST.hostname)) {
	throw new Error("refusing a non-local harness URL");
}

const pool = createPool(10);
const workspaces: string[] = [];
const vaultSecretIds: string[] = [];

// ─── routing-flip proxy (127.0.0.1 only) ─────────────────────────────────────
type ProxiedRequest = { readonly path: string; readonly search: string };
type Rule = (request: ProxiedRequest) => Promise<void>;
let rules: Rule[] = [];
let proxy: Server;

const startProxy = async (): Promise<number> => {
	proxy = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const url = new URL(req.url ?? "/", "http://proxy");
		// supabase-js calls <url>/rest/v1/…; the harness PostgREST serves /….
		const path = url.pathname.replace(/^\/rest\/v1/, "") || "/";
		for (const rule of rules) {
			await rule({ path, search: decodeURIComponent(url.search) });
		}
		const upstream = forwardRequest(
			{
				hostname: REST.hostname,
				port: REST.port,
				method: req.method,
				path: `${path}${url.search}`,
				headers: { ...req.headers, host: REST.host },
			},
			(response) => {
				res.writeHead(response.statusCode ?? 502, response.headers);
				response.pipe(res);
			},
		);
		upstream.on("error", () => {
			res.writeHead(502);
			res.end();
		});
		upstream.end(Buffer.concat(chunks));
	});
	await new Promise<void>((resolve) =>
		proxy.listen(0, "127.0.0.1", () => resolve()),
	);
	return (proxy.address() as { readonly port: number }).port;
};

// ─── seeding ────────────────────────────────────────────────────────────────
const digits = (lead: string) => `${lead}${randomInt(10 ** 12, 10 ** 13 - 1)}`;
let e164 = 0;

const addChannel = async (
	workspaceId: string,
	phoneNumberId: string,
	wabaId: string,
	isActive: boolean,
): Promise<string> => {
	e164 += 1;
	const result = await pool.query<{ id: string }>(
		`insert into public.channels (workspace_id, waba_id, phone_number_id, phone_number_e164, is_active)
		 values ($1, $2, $3, $4, $5) returning id`,
		[
			workspaceId,
			wabaId,
			phoneNumberId,
			`+155501${String(e164 % 100).padStart(2, "0")}`,
			isActive,
		],
	);
	return result.rows[0].id;
};

type Tenant = {
	readonly workspaceId: string;
	readonly secret: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
	readonly channelId: string;
};

/** A workspace with one active Meta channel and its own signing secret. */
const tenant = async (): Promise<Tenant> => {
	const workspaceId = randomUUID();
	workspaces.push(workspaceId);
	await pool.query(
		"insert into public.workspaces (id, slug, name) values ($1, $2, 'pg harness')",
		[workspaceId, `pg-harness-${workspaceId.slice(0, 8)}`],
	);
	const phoneNumberId = digits("9");
	const wabaId = digits("8");
	const channelId = await addChannel(workspaceId, phoneNumberId, wabaId, true);
	const secret = randomBytes(24).toString("hex");
	const created = await pool.query<{ id: string }>(
		"select vault.create_secret($1::text, $2::text, $3::text) as id",
		[secret, `pg_harness_${workspaceId}_${randomUUID()}`, "pg harness"],
	);
	vaultSecretIds.push(created.rows[0].id);
	await pool.query(
		`insert into app_private.workspace_secret_bindings
		   (id, workspace_id, secret_kind, vault_secret_id, masked_hint, rotated_at, validation_status)
		 values ($1, $2, 'webhook-signing-secret', $3::uuid, '••••', now(), 'unknown')`,
		[randomUUID(), workspaceId, created.rows[0].id],
	);
	return { workspaceId, secret, phoneNumberId, wabaId, channelId };
};

// ─── deliveries (what the ingress Lambda stores and sends) ──────────────────
const objects = new Map<string, RawWebhookObject>();
const store = { get: async (key: string) => objects.get(key) ?? null };

const envelope = (entry: unknown[]) =>
	JSON.stringify({ object: "whatsapp_business_account", entry });
const messagesChange = (phoneNumberId: string) => ({
	field: "messages",
	value: {
		messaging_product: "whatsapp",
		metadata: {
			display_phone_number: "15550142",
			phone_number_id: phoneNumberId,
		},
		messages: [
			{
				from: "15550143",
				id: `wamid.pg-harness-${randomUUID()}`,
				timestamp: "1763460000",
				type: "text",
				text: { body: "synthetic body" },
			},
		],
	},
});
const templateChange = () => ({
	field: "message_template_status_update",
	value: {
		event: "APPROVED",
		message_template_id: randomInt(10 ** 9, 10 ** 10 - 1),
		message_template_name: "synthetic_template",
		message_template_language: "en",
	},
});

const deliver = (body: string, secret: string) => {
	const bytes = Buffer.from(body, "utf8");
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const receivedAt = new Date();
	const key = buildRawWebhookKey(sha256, receivedAt);
	objects.set(key, {
		body: bytes,
		metadata: {
			source: "meta",
			"hub-signature-256": `sha256=${createHmac("sha256", secret).update(bytes).digest("hex")}`,
			"edge-key": "platform",
			"received-at": receivedAt.toISOString(),
		},
	});
	const message = JSON.stringify({
		s3Key: key,
		sha256,
		receivedAt: receivedAt.toISOString(),
		phoneNumberId: null,
	});
	return { sha256, message };
};

type Delivery = ReturnType<typeof deliver>;
const logs: Record<string, unknown>[] = [];
let processMessage: (message: {
	readonly messageId: string;
	readonly receiptHandle: string;
	readonly body: string;
	readonly receiveCount: number;
}) => Promise<IngestResult>;

const run = async (d: Delivery, receiveCount = 1) => {
	const result = await processMessage({
		messageId: randomUUID(),
		receiptHandle: `rh-${randomUUID()}`,
		body: d.message,
		receiveCount,
	});
	const line = logs.filter(
		(entry) => entry.sha256Prefix === d.sha256.slice(0, 12),
	);
	return { result, log: line.at(-1) ?? {} };
};

const rowsFor = async (sha256: string) =>
	(
		await pool.query<{
			workspace_id: string;
			channel_id: string | null;
			signature_valid: boolean;
			status: string;
		}>(
			"select workspace_id, channel_id, signature_valid, processing_status::text as status from public.webhook_events where dedupe_key = $1",
			[`meta:${sha256}`],
		)
	).rows;
const countIn = async (table: "webhook_events" | "outbox_jobs", ws: string) =>
	(
		await pool.query<{ n: number }>(
			`select count(*)::int as n from public.${table} where workspace_id = $1`,
			[ws],
		)
	).rows[0].n;

const ENV_KEYS = [
	"NEXT_PUBLIC_SUPABASE_URL",
	"SUPABASE_SERVICE_ROLE_KEY",
	"SUPABASE_SECRET_KEY",
	"SELF_HOSTED",
	"WEBHOOK_SIGNATURE_SECRET",
] as const;
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

beforeAll(async () => {
	const port = await startProxy();
	// The processor's @repo/database (createAdminClient) talks to the proxy.
	process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${port}`;
	process.env.SUPABASE_SERVICE_ROLE_KEY = signHarnessJwt({
		role: "service_role",
	});
	delete process.env.SUPABASE_SECRET_KEY;
	delete process.env.SELF_HOSTED;
	delete process.env.WEBHOOK_SIGNATURE_SECRET;
	const { createIngestProcessor } = await import(
		"../../../apps/worker/src/ingest/processor"
	);
	processMessage = createIngestProcessor({
		store,
		log: (_level, record) => logs.push(record),
	});
});

afterAll(async () => {
	for (const ws of workspaces) {
		await pool.query("delete from public.outbox_jobs where workspace_id = $1", [
			ws,
		]);
		await pool.query(
			"delete from public.webhook_events where workspace_id = $1",
			[ws],
		);
		await dropWorkspace(pool, ws);
	}
	await pool.query("delete from vault.secrets where id = any($1::uuid[])", [
		vaultSecretIds,
	]);
	await pool.end();
	proxy.closeAllConnections();
	await new Promise<void>((resolve) => proxy.close(() => resolve()));
	for (const [key, value] of savedEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

describe("worker ingest storage pin (real processor + real @repo/database, D-7)", () => {
	it("routing flips between the processor's checks and the write (review pr-1652 item 4) → 0 rows in V or anywhere, no job, kept; the redelivery is a mismatch", async () => {
		const a = await tenant();
		const v = await tenant();
		const sharedWaba = digits("4");
		const aOnW = await addChannel(a.workspaceId, digits("3"), sharedWaba, true);
		const vOnW = await addChannel(
			v.workspaceId,
			digits("2"),
			sharedWaba,
			false,
		);
		const d = deliver(
			envelope([{ id: sharedWaba, changes: [templateChange()] }]),
			a.secret,
		);
		let flipped = false;
		rules = [
			async (request) => {
				// The adapter's first query (dedupe lookup) comes after every
				// processor lookup: activate V's channel on W, deactivate A's.
				if (
					!flipped &&
					request.path === "/webhook_events" &&
					request.search.includes(`meta:${d.sha256}`)
				) {
					flipped = true;
					await pool.query(
						"update public.channels set is_active = false where id = $1",
						[aOnW],
					);
					await pool.query(
						"update public.channels set is_active = true where id = $1",
						[vOnW],
					);
				}
			},
		];
		const first = await run(d);
		rules = [];

		expect(flipped).toBe(true);
		expect(await countIn("webhook_events", v.workspaceId)).toBe(0);
		expect(await rowsFor(d.sha256)).toEqual([]);
		expect(first.result).toEqual({ outcome: "transient_error", delete: false });
		expect(first.log).toMatchObject({
			stage: "record_webhook_event",
			errorDetail: expect.stringContaining(
				"different workspace than the verified one",
			),
		});
		expect(await countIn("outbox_jobs", v.workspaceId)).toBe(0);
		expect(await countIn("outbox_jobs", a.workspaceId)).toBe(0);

		// The redelivery resolves W to V: V's secret decides → mismatch, kept.
		const again = await run(d, 2);
		expect(again.result).toEqual({
			outcome: "signature_mismatch",
			delete: false,
		});
		expect(await rowsFor(d.sha256)).toEqual([]);
		expect(await countIn("webhook_events", v.workspaceId)).toBe(0);
	});

	it("genuine deliveries are stored pinned, on the verified workspace's own channel: phone only, template only, phone + template", async () => {
		const g = await tenant();
		const bodies = [
			envelope([{ id: g.wabaId, changes: [messagesChange(g.phoneNumberId)] }]),
			envelope([{ id: g.wabaId, changes: [templateChange()] }]),
			envelope([
				{ id: g.wabaId, changes: [messagesChange(g.phoneNumberId)] },
				{ id: g.wabaId, changes: [templateChange()] },
			]),
		];
		for (const body of bodies) {
			const d = deliver(body, g.secret);
			expect((await run(d)).result).toEqual({
				outcome: "recorded",
				delete: true,
			});
			expect(await rowsFor(d.sha256)).toEqual([
				{
					workspace_id: g.workspaceId,
					channel_id: g.channelId,
					signature_valid: true,
					status: "processed",
				},
			]);
			expect((await run(d, 2)).result).toEqual({
				outcome: "duplicate",
				delete: true,
			});
		}
		expect(await countIn("outbox_jobs", g.workspaceId)).toBe(bodies.length);
	});
});
