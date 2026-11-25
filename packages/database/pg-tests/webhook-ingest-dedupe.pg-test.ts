// BORD-1110 (ADR Q §3.5, §9 item 4): the worker ingest consumer's dedupe on real
// Postgres + PostgREST. apps/worker/src/ingest/processor.ts records a delivery
// with recordWebhookEvent(dedupeKey `${source}:${sha256}`, pinned to the
// verified workspace) and then queues process_webhook_event with dedupe
// `webhook:<event id>`; a duplicate outbox conflict counts as success. This
// suite runs that exact call sequence through
// the production adapters (the public functions only add createAdminClient):
// the same message twice, and the same body under concurrent messages, give one
// webhook_events row and one job. Synthetic body and generated ids only. The
// real processor runs against the harness in worker-ingest-pin.pg-test.ts.
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { queueOutboxJobInSupabase } from "../src/adapters/messages";
import { recordWebhookEventInSupabase } from "../src/adapters/webhook";
import { OUTBOX_PRIORITY } from "../src/outbox-priorities";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(20);
const rest = createRestClient("service_role");
const seeded: SeededWorkspace[] = [];

const freshWorkspace = async () => {
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	return ws;
};

const phoneNumberIdOf = async (ws: SeededWorkspace) =>
	(
		await pool.query<{ phone_number_id: string }>(
			"select phone_number_id from public.channels where id = $1",
			[ws.channelId],
		)
	).rows[0].phone_number_id;

/** A synthetic Meta delivery for the workspace's channel. */
const syntheticDelivery = (phoneNumberId: string) => {
	const rawBody = JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: `waba-${randomUUID()}`,
				changes: [
					{
						field: "messages",
						value: {
							metadata: { phone_number_id: phoneNumberId },
							messages: [
								{
									from: "15550144",
									id: `wamid.pg-harness-${randomUUID()}`,
									type: "text",
									text: { body: "synthetic body" },
								},
							],
						},
					},
				],
			},
		],
	});
	const sha256 = createHash("sha256").update(rawBody).digest("hex");
	const signature = `sha256=${createHmac("sha256", randomBytes(16).toString("hex")).update(rawBody).digest("hex")}`;
	return { rawBody, sha256, signature };
};

/** processor.ts steps 8-10 for a valid `messages` delivery, against the harness. */
const ingestOnce = async (
	delivery: ReturnType<typeof syntheticDelivery>,
	ws: SeededWorkspace,
	phoneNumberId: string,
) => {
	const traceId = randomUUID();
	const event = await recordWebhookEventInSupabase(rest, {
		source: "meta",
		topic: "messages",
		dedupeKey: `meta:${delivery.sha256}`,
		signatureHeader: delivery.signature,
		signatureValid: true,
		requestHeaders: { "x-hub-signature-256": delivery.signature },
		rawBody: delivery.rawBody,
		payload: JSON.parse(delivery.rawBody),
		// D-7: pinned to the verified workspace (BORD-1131), as the processor does.
		workspaceId: ws.workspaceId,
		phoneNumberId,
		traceId,
	});
	try {
		const job = await queueOutboxJobInSupabase(
			rest,
			{
				jobType: "process_webhook_event",
				dedupeKey: `webhook:${event.id}`,
				priority: OUTBOX_PRIORITY.WEBHOOK_INGEST,
				traceId,
				payload: {
					webhookEventId: event.id,
					topic: "messages",
					messageCount: 1,
					statusCount: 0,
				},
			},
			event.workspace_id,
		);
		return { outcome: "recorded" as const, eventId: event.id, jobId: job.id };
	} catch (error) {
		if (!String(error).includes("outbox_jobs_workspace_id_dedupe_key_key")) {
			throw error;
		}
		return { outcome: "duplicate" as const, eventId: event.id };
	}
};

const counts = async (workspaceId: string, sha256: string) => {
	const events = await pool.query<{
		id: string;
		workspace_id: string;
		channel_id: string | null;
		signature_valid: boolean;
		processing_status: string;
	}>(
		"select id, workspace_id, channel_id, signature_valid, processing_status::text from public.webhook_events where dedupe_key = $1",
		[`meta:${sha256}`],
	);
	const jobs = await pool.query<{
		id: string;
		dedupe_key: string;
		priority: number;
	}>(
		"select id, dedupe_key, priority from public.outbox_jobs where workspace_id = $1 and job_type = 'process_webhook_event'",
		[workspaceId],
	);
	return { events: events.rows, jobs: jobs.rows };
};

afterAll(async () => {
	for (const ws of seeded) {
		await pool.query("delete from public.outbox_jobs where workspace_id = $1", [
			ws.workspaceId,
		]);
		await pool.query(
			"delete from public.webhook_events where workspace_id = $1",
			[ws.workspaceId],
		);
		await dropWorkspace(pool, ws.workspaceId);
	}
	await pool.end();
});

describe("worker ingest dedupe (real Postgres + PostgREST)", () => {
	it("the same message twice → one webhook_events row and one process_webhook_event job", async () => {
		const ws = await freshWorkspace();
		const phoneNumberId = await phoneNumberIdOf(ws);
		const delivery = syntheticDelivery(phoneNumberId);

		const first = await ingestOnce(delivery, ws, phoneNumberId);
		const again = await ingestOnce(delivery, ws, phoneNumberId);

		expect(first.outcome).toBe("recorded");
		expect(again).toEqual({ outcome: "duplicate", eventId: first.eventId });
		const { events, jobs } = await counts(ws.workspaceId, delivery.sha256);
		expect(events).toEqual([
			{
				id: first.eventId,
				workspace_id: ws.workspaceId,
				channel_id: ws.channelId,
				signature_valid: true,
				processing_status: "processed",
			},
		]);
		expect(jobs).toEqual([
			{
				id: first.outcome === "recorded" ? first.jobId : "",
				dedupe_key: `webhook:${first.eventId}`,
				priority: OUTBOX_PRIORITY.WEBHOOK_INGEST,
			},
		]);
	});

	it("the same body under 6 concurrent messages → one row, one job, every run a success", async () => {
		const ws = await freshWorkspace();
		const phoneNumberId = await phoneNumberIdOf(ws);
		const delivery = syntheticDelivery(phoneNumberId);

		const results = await Promise.all(
			Array.from({ length: 6 }, () => ingestOnce(delivery, ws, phoneNumberId)),
		);

		expect(new Set(results.map((result) => result.eventId)).size).toBe(1);
		expect(
			results.filter((result) => result.outcome === "recorded"),
		).toHaveLength(1);
		const { events, jobs } = await counts(ws.workspaceId, delivery.sha256);
		expect(events).toHaveLength(1);
		expect(jobs).toHaveLength(1);
	});

	it("the dedupe key is global: the same body recorded for another tenant's phone, even pinned to it, returns the first tenant's row", async () => {
		// Why the worker still re-checks webhookEvent.workspace_id before queueing
		// (ADR D-6): the dedupe lookup runs before the pinned routing.
		const a = await freshWorkspace();
		const b = await freshWorkspace();
		const bPhone = await phoneNumberIdOf(b);
		const aPhone = await phoneNumberIdOf(a);
		const delivery = syntheticDelivery(bPhone);

		const first = await ingestOnce(delivery, b, bPhone);
		const replayed = await recordWebhookEventInSupabase(rest, {
			source: "meta",
			topic: "messages",
			dedupeKey: `meta:${delivery.sha256}`,
			signatureHeader: delivery.signature,
			signatureValid: true,
			requestHeaders: { "x-hub-signature-256": delivery.signature },
			rawBody: delivery.rawBody,
			payload: JSON.parse(delivery.rawBody),
			workspaceId: a.workspaceId,
			phoneNumberId: aPhone,
			traceId: randomUUID(),
		});

		expect(replayed.id).toBe(first.eventId);
		expect(replayed.workspace_id).toBe(b.workspaceId);
		expect((await counts(a.workspaceId, delivery.sha256)).jobs).toHaveLength(0);
	});

	it("an explicit workspaceId with neither a phone nor a WABA id gets no channel and is rejected (channel_id '' is not a uuid): only such rows (invalid_json/invalid_payload, account_update) cannot be pinned", async () => {
		const ws = await freshWorkspace();
		const body = '{"object": "whatsapp_business_account", not json';
		const sha256 = createHash("sha256").update(body).digest("hex");
		await expect(
			recordWebhookEventInSupabase(rest, {
				source: "meta",
				topic: "invalid_json",
				dedupeKey: `meta:${sha256}`,
				signatureValid: true,
				rawBody: body,
				payload: { parseError: true, bodyHash: sha256 },
				workspaceId: ws.workspaceId,
				traceId: randomUUID(),
			}),
		).rejects.toThrow(/uuid/i);
		const rows = await pool.query<{ n: number }>(
			"select count(*)::int as n from public.webhook_events where dedupe_key = $1",
			[`meta:${sha256}`],
		);
		expect(rows.rows[0].n).toBe(0);
	});

	it("D-7 (a) at the storage layer: A's phone + V's template WABA is routed to V by WABA; with every id A's it lands in A", async () => {
		// The unpinned adapter routes by WABA first, then phone (webhook.ts:1139-1210),
		// which is why the worker checks every entry WABA id and phone id against the
		// verified workspace before it stores anything. Once every id resolves to A,
		// the same routing can only land in A; an ownership change between the
		// check and the write is refused by the pinned write
		// (worker-ingest-pin.pg-test.ts).
		const a = await freshWorkspace();
		const v = await freshWorkspace();
		const aPhone = await phoneNumberIdOf(a);
		const wabaOf = async (ws: SeededWorkspace) =>
			(
				await pool.query<{ waba_id: string }>(
					"select waba_id from public.channels where id = $1",
					[ws.channelId],
				)
			).rows[0].waba_id;
		const record = async (wabaId: string) => {
			const delivery = syntheticDelivery(aPhone);
			return recordWebhookEventInSupabase(rest, {
				source: "meta",
				topic: "message_template_status_update",
				dedupeKey: `meta:${delivery.sha256}`,
				signatureHeader: delivery.signature,
				signatureValid: true,
				requestHeaders: { "x-hub-signature-256": delivery.signature },
				rawBody: delivery.rawBody,
				payload: JSON.parse(delivery.rawBody),
				phoneNumberId: aPhone,
				wabaId,
				traceId: randomUUID(),
			});
		};

		const crossTenant = await record(await wabaOf(v));
		expect(crossTenant.workspace_id).toBe(v.workspaceId);

		const ownTenant = await record(await wabaOf(a));
		expect(ownTenant.workspace_id).toBe(a.workspaceId);
	});

	it("a different body gets its own row and job", async () => {
		const ws = await freshWorkspace();
		const phoneNumberId = await phoneNumberIdOf(ws);
		const one = syntheticDelivery(phoneNumberId);
		const two = syntheticDelivery(phoneNumberId);
		expect(two.sha256).not.toBe(one.sha256);

		await ingestOnce(one, ws, phoneNumberId);
		await ingestOnce(two, ws, phoneNumberId);
		await ingestOnce(one, ws, phoneNumberId);

		expect((await counts(ws.workspaceId, one.sha256)).events).toHaveLength(1);
		expect((await counts(ws.workspaceId, two.sha256)).events).toHaveLength(1);
		expect((await counts(ws.workspaceId, one.sha256)).jobs).toHaveLength(2);
	});
});
