/**
 * BORD-1110 (ADR Q §3.5, §8 Q5, §9 items 2, 4, 8, 11): the worker ingest
 * processor replays the api ingest (apps/api/lib/meta-webhook.ts
 * ingestMetaWebhookInner) from the raw S3 body. `@repo/database` is faked at the
 * module boundary with the adapter's dedupe and routing rules, including the
 * BORD-1131 lookups and pinned storage path (test-support.ts);
 * packages/database/pg-tests/webhook-ingest-dedupe.pg-test.ts proves the dedupe
 * on real Postgres, and worker-ingest-pin.pg-test.ts runs this processor there.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { QUEUE_LOG_EVENTS } from "@repo/queue";
import { webhookEnvelopeSchema } from "@repo/whatsapp";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createIngestConsumer } from "./consumer";
import { createIngestProcessor, MAX_ROUTING_IDS } from "./processor";
import {
	accountUpdateBody,
	addTenant,
	captureConsole,
	createFakeRawStore,
	createFakeSqs,
	type Delivery,
	deliver,
	fakeDatabase,
	messagesBody,
	mmTermsSignedBody,
	productionError,
	SYNTHETIC_DISPLAY_NUMBER,
	SYNTHETIC_TEXT,
	SYNTHETIC_WA_ID,
	secretReadTypeError,
	signBytes,
	sqsMessage,
	syntheticBusinessId,
	templateStatusBody,
} from "./test-support";

vi.mock(
	"@repo/database",
	async () => (await import("./test-support")).fakeDatabase.module,
);

const QUEUE_URL =
	"https://sqs.eu-south-1.amazonaws.com/000000000000/sb12-ingest";
const db = fakeDatabase.module;
const { state } = fakeDatabase;
const raw = createFakeRawStore();
const logs = captureConsole();
const processor = createIngestProcessor({ store: raw.store });
const run = (body: string, receiveCount = 1) =>
	processor(sqsMessage(body, receiveCount));

// (i) Everything that must never reach a log line, collected across the file.
const forbidden = new Set<string>([
	SYNTHETIC_TEXT,
	SYNTHETIC_DISPLAY_NUMBER,
	SYNTHETIC_WA_ID,
	"?w=",
	"hub.",
]);
const tenant = (options?: { readonly withSecret?: boolean }) => {
	const created = addTenant(options);
	forbidden.add(created.secret);
	forbidden.add(created.phoneNumberId);
	forbidden.add(created.wabaId);
	return created;
};
const delivery = (input: Parameters<typeof deliver>[1]): Delivery => {
	const created = deliver(raw, input);
	forbidden.add(created.sha256);
	forbidden.add(created.bytes.toString("utf8"));
	if (created.signature) {
		forbidden.add(created.signature);
		forbidden.add(created.signature.slice("sha256=".length));
	}
	return created;
};
const secret = () => {
	const value = randomBytes(24).toString("hex");
	forbidden.add(value);
	return value;
};
const linesFor = (sha256: string) =>
	logs.lines.filter((line) => line.includes(sha256.slice(0, 12)));
const eventsFor = (sha256: string) =>
	linesFor(sha256).map((line) => JSON.parse(line) as Record<string, unknown>);

/** An entry whose only change carries `phoneNumberId` (no messages). */
const phoneEntry = (wabaId: string, phoneNumberId: string) => ({
	id: wabaId,
	changes: [
		{
			field: "messages",
			value: { metadata: { phone_number_id: phoneNumberId }, statuses: [] },
		},
	],
});

beforeEach(() => {
	fakeDatabase.reset();
	raw.objects.clear();
	raw.failures.length = 0;
	raw.store.get.mockClear();
	delete process.env.SELF_HOSTED;
	delete process.env.WEBHOOK_SIGNATURE_SECRET;
});

afterAll(() => {
	logs.restore();
	delete process.env.SELF_HOSTED;
	delete process.env.WEBHOOK_SIGNATURE_SECRET;
});

describe("worker ingest processor (BORD-1110)", () => {
	it("(a) S3 object + message → one webhook_events row and one process_webhook_event job in the api's shapes; deleted", async () => {
		const a = tenant();
		const body = messagesBody(a);
		const d = delivery({
			body,
			signWith: a.secret,
			edgeKey: `ws:${a.workspaceId}`,
			phoneNumberId: a.phoneNumberId,
		});

		expect(await run(d.message)).toEqual({ outcome: "recorded", delete: true });

		expect(db.lookupWorkspaceByPhoneNumberId).toHaveBeenCalledWith(
			a.phoneNumberId,
		);
		expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
			"webhook-signing-secret",
			a.workspaceId,
		);
		expect(state.events).toHaveLength(1);
		const [event] = state.events;
		expect(event.workspaceId).toBe(a.workspaceId);
		const traceId = event.input.traceId;
		expect(traceId).toMatch(/^[0-9a-f-]{36}$/);
		// apps/api/lib/meta-webhook.ts:649-662 with deliveryId absent (Meta sends none).
		expect(event.input).toEqual({
			source: "meta",
			topic: "messages",
			dedupeKey: `meta:${d.sha256}`,
			signatureHeader: d.signature,
			signatureValid: true,
			requestHeaders: { "x-hub-signature-256": d.signature },
			rawBody: body,
			payload: JSON.parse(body),
			// BORD-1131 / D-7: storage pinned to the verified workspace.
			workspaceId: a.workspaceId,
			phoneNumberId: a.phoneNumberId,
			wabaId: undefined,
			traceId,
		});
		expect(event.channelId).toBe(a.channelId);
		// meta-webhook.ts:697-712.
		expect(state.jobs).toHaveLength(1);
		expect(state.jobs[0].input).toEqual({
			jobType: "process_webhook_event",
			dedupeKey: `webhook:${event.id}`,
			priority: 10,
			workspaceId: a.workspaceId,
			traceId,
			payload: {
				webhookEventId: event.id,
				topic: "messages",
				messageCount: 1,
				statusCount: 0,
			},
		});
		expect(eventsFor(d.sha256)).toEqual([
			expect.objectContaining({
				level: "info",
				event: "ingest.recorded",
				outcome: "recorded",
				action: "delete",
				source: "meta",
				sha256Prefix: d.sha256.slice(0, 12),
				receiveCount: 1,
				latencyMs: expect.any(Number),
				webhookEventId: event.id,
				workspaceId: a.workspaceId,
				edgeKey: `ws:${a.workspaceId}`,
			}),
		]);
	});

	it("(b) the same message twice and the same body under two messages → one row, one job, every message deleted (§9 item 4)", async () => {
		const a = tenant();
		const body = messagesBody(a);
		const first = delivery({ body, signWith: a.secret });
		const nextDay = delivery({
			body,
			signWith: a.secret,
			receivedAt: new Date("2026-11-19T00:00:05.000Z"),
		});
		expect(nextDay.key).not.toBe(first.key);
		expect(nextDay.sha256).toBe(first.sha256);

		expect([
			await run(first.message),
			await run(first.message, 2),
			await run(nextDay.message),
		]).toEqual([
			{ outcome: "recorded", delete: true },
			{ outcome: "duplicate", delete: true },
			{ outcome: "duplicate", delete: true },
		]);
		expect(state.events).toHaveLength(1);
		expect(state.jobs).toHaveLength(1);
		expect(
			eventsFor(first.sha256).map((line) => [line.event, line.outcome]),
		).toEqual([
			["ingest.recorded", "recorded"],
			["ingest.duplicate", "duplicate"],
			["ingest.duplicate", "duplicate"],
		]);
	});

	it("(b) through the SQS loop, concurrently: one row, one job, all three messages deleted", async () => {
		const a = tenant();
		const body = messagesBody(a);
		const d = delivery({ body, signWith: a.secret });
		const sqs = createFakeSqs();
		const consumer = createIngestConsumer({
			transport: sqs.transport,
			queueUrl: QUEUE_URL,
			concurrency: 4,
			processMessage: processor,
		});
		const handles = [
			sqs.send(d.message),
			sqs.send(d.message),
			sqs.send(d.message),
		];
		await vi.waitFor(() => expect(sqs.deleted).toHaveLength(3));
		expect(await consumer.shutdown(1000)).toEqual({
			drained: true,
			inFlight: 0,
		});
		expect([...sqs.deleted].sort()).toEqual([...handles].sort());
		expect(state.events).toHaveLength(1);
		expect(state.jobs).toHaveLength(1);
	});

	it("(c) body hash mismatch and key-suffix mismatch → no row, message kept (§9 item 11)", async () => {
		const a = tenant();
		const body = messagesBody(a);
		const tampered = delivery({
			body,
			signWith: a.secret,
			storedBytes: Buffer.from(body.replace(SYNTHETIC_TEXT, "tampered")),
		});
		expect(await run(tampered.message)).toEqual({
			outcome: "hash_mismatch",
			delete: false,
		});

		const other = delivery({ body: messagesBody(a), signWith: a.secret });
		const wrongSuffix = JSON.stringify({
			...JSON.parse(other.message),
			sha256: tampered.sha256,
		});
		raw.store.get.mockClear();
		expect(await run(wrongSuffix)).toEqual({
			outcome: "hash_mismatch",
			delete: false,
		});
		expect(raw.store.get).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(db.queueOutboxJob).not.toHaveBeenCalled();
		expect(
			eventsFor(tampered.sha256).map((line) => [line.event, line.stage]),
		).toEqual([
			["ingest.failed", "verify_hash"],
			["ingest.failed", "parse_message"],
		]);
	});

	it("(d) missing object (null), AccessDenied, checksum error, S3 timeout → no row, message kept", async () => {
		const a = tenant();
		const gone = delivery({ body: messagesBody(a), signWith: a.secret });
		raw.objects.delete(gone.key);
		expect(await run(gone.message)).toEqual({
			outcome: "missing_object",
			delete: false,
		});

		const denied = delivery({ body: messagesBody(a), signWith: a.secret });
		raw.failures.push(
			Object.assign(new Error("Access Denied"), {
				name: "AccessDenied",
				$metadata: { httpStatusCode: 403 },
			}),
		);
		expect(await run(denied.message)).toEqual({
			outcome: "missing_object",
			delete: false,
		});
		raw.failures.push(
			new Error(
				'Checksum mismatch: expected "a" but received "b" in response header',
			),
		);
		expect(await run(denied.message, 2)).toEqual({
			outcome: "hash_mismatch",
			delete: false,
		});
		raw.failures.push(
			Object.assign(new Error("socket timed out"), { name: "TimeoutError" }),
		);
		expect(await run(denied.message, 3)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(db.queueOutboxJob).not.toHaveBeenCalled();
	});

	it("(e) tenant A's valid signature on a body naming tenant B's phone number → no OLTP write, ingest.signature_mismatch, kept for the DLQ (§9 item 2, D-6)", async () => {
		const a = tenant();
		const b = tenant();
		const d = delivery({
			body: messagesBody(b),
			signWith: a.secret,
			hint: a.workspaceId,
			edgeKey: `ws:${a.workspaceId}`,
		});

		expect(await run(d.message)).toEqual({
			outcome: "signature_mismatch",
			delete: false,
		});
		// The phone number id overrides the ?w= hint, as in the api (meta-webhook.ts:518-521).
		expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
			"webhook-signing-secret",
			b.workspaceId,
		);
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(db.queueOutboxJob).not.toHaveBeenCalled();
		const lines = linesFor(d.sha256);
		expect(lines).toHaveLength(1);
		// The metric filter on /sb12/worker matches this literal (ADR Appendix B).
		expect(lines[0]).toContain('"event":"ingest.signature_mismatch"');
		expect(JSON.parse(lines[0])).toEqual({
			level: "warn",
			event: QUEUE_LOG_EVENTS.ingestSignatureMismatch,
			outcome: "signature_mismatch",
			action: "keep",
			stage: "verify_signature",
			reason: "signature_invalid",
			source: "meta",
			sha256Prefix: d.sha256.slice(0, 12),
			bytes: d.bytes.length,
			workspaceId: b.workspaceId,
			edgeKey: `ws:${a.workspaceId}`,
			receiveCount: 1,
			traceId: expect.any(String),
			latencyMs: expect.any(Number),
		});
		// Every receive logs it again (metric on every receive), and it stays kept.
		expect(await run(d.message, 5)).toEqual({
			outcome: "signature_mismatch",
			delete: false,
		});
		expect(linesFor(d.sha256)).toHaveLength(2);
	});

	it("(e) a body with tenant A's phone number and a template change for tenant B's WABA, signed by A → routing_conflict, no row, kept", async () => {
		const a = tenant();
		const b = tenant();
		const messages = JSON.parse(messagesBody(a));
		const template = JSON.parse(templateStatusBody(b.wabaId));
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [...template.entry, ...messages.entry],
		});
		const d = delivery({ body, signWith: a.secret });
		expect(await run(d.message)).toEqual({
			outcome: "routing_conflict",
			delete: false,
		});
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			event: "ingest.signature_mismatch",
			reason: "foreign_routing_id",
			workspaceId: a.workspaceId,
			action: "keep",
		});

		// Same shape inside one tenant: recorded.
		const own = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				...JSON.parse(templateStatusBody(a.wabaId)).entry,
				...messages.entry,
			],
		});
		const ownDelivery = delivery({ body: own, signWith: a.secret });
		expect(await run(ownDelivery.message)).toEqual({
			outcome: "recorded",
			delete: true,
		});
		expect(state.events[0].input).toMatchObject({
			phoneNumberId: a.phoneNumberId,
			wabaId: a.wabaId,
		});
	});

	it("(f) a workspace without its own secret (hosted: vault_secret_missing is thrown) → transient, nothing written, kept (D-6)", async () => {
		const c = tenant({ withSecret: false });
		const d = delivery({
			body: accountUpdateBody(),
			signWith: secret(),
			hint: c.workspaceId,
		});
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
			"webhook-signing-secret",
			c.workspaceId,
		);
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			event: "ingest.failed",
			stage: "resolve_signature_secret",
			error: "Error",
			action: "keep",
		});
	});

	it("(f) the platform secret is used only when no workspace resolves and SELF_HOSTED=true (api parity)", async () => {
		tenant();
		const platform = secret();
		process.env.WEBHOOK_SIGNATURE_SECRET = platform;
		const unknownPhone = `7${Date.now()}`;
		forbidden.add(unknownPhone);
		const body = messagesBody({
			phoneNumberId: unknownPhone,
			wabaId: "waba-synthetic",
		});
		const d = delivery({ body, signWith: platform });

		// Hosted: an unresolvable phone number id is transient, never "no workspace".
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			stage: "resolve_workspace",
			reason: "unresolved_routing_id",
			lookup: "not_found",
		});

		// Self-hosted keeps the api's fallback: the platform secret verifies, the
		// row goes to the adapter with the api's input (which cannot place a row
		// without a channel: transient, kept).
		process.env.SELF_HOSTED = "true";
		expect(await run(d.message, 2)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.recordWebhookEvent).toHaveBeenCalledTimes(1);
		expect(db.recordWebhookEvent.mock.calls[0]?.[0]).toMatchObject({
			phoneNumberId: unknownPhone,
			signatureValid: true,
		});
		// No verified workspace (platform secret): not pinned, as in the api.
		expect(
			db.recordWebhookEvent.mock.calls[0]?.[0].workspaceId,
		).toBeUndefined();
	});

	it("(g) invalid JSON / invalid payload with a tenant-valid signature → the api's exact row input; stored → deleted, unplaceable → kept", async () => {
		const a = tenant();
		const notJson = `{"object": "whatsapp_business_account", ${SYNTHETIC_TEXT}`;
		const d1 = delivery({
			body: notJson,
			signWith: a.secret,
			hint: a.workspaceId,
		});
		// Hosted: the api's invalid row carries no routing input, so the adapter
		// cannot place it (the api answers 503 for ever); kept → DLQ.
		expect(await run(d1.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		const traceId = db.recordWebhookEvent.mock.calls[0]?.[0].traceId;
		// meta-webhook.ts:564-578 verbatim (deliveryId absent).
		expect(db.recordWebhookEvent.mock.calls[0]?.[0]).toEqual({
			source: "meta",
			topic: "invalid_json",
			dedupeKey: `meta:${d1.sha256}`,
			signatureHeader: d1.signature,
			signatureValid: true,
			requestHeaders: { "x-hub-signature-256": d1.signature },
			rawBody: notJson,
			payload: { parseError: true, bodyHash: d1.sha256 },
			traceId,
		});
		const row = {
			id: randomUUID(),
			topic: undefined,
			source: "meta",
			signatureValid: true,
			receivedAt: "2026-11-18T10:00:00.000Z",
			payload: {},
			workspace_id: a.workspaceId,
		};
		db.recordWebhookEvent.mockResolvedValueOnce(row);
		expect(await run(d1.message, 2)).toEqual({
			outcome: "invalid_json",
			delete: true,
		});

		const notEnvelope = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [{ id: 42, changes: [] }],
		});
		const d2 = delivery({
			body: notEnvelope,
			source: "whatsapp",
			signWith: a.secret,
			hint: a.workspaceId,
		});
		db.recordWebhookEvent.mockResolvedValueOnce(row);
		expect(await run(d2.message)).toEqual({
			outcome: "invalid_payload",
			delete: true,
		});
		const issues = webhookEnvelopeSchema.safeParse(JSON.parse(notEnvelope));
		expect(issues.success).toBe(false);
		// meta-webhook.ts:606-620 verbatim.
		expect(db.recordWebhookEvent.mock.calls.at(-1)?.[0]).toEqual({
			source: "whatsapp",
			topic: "invalid_payload",
			dedupeKey: `whatsapp:${d2.sha256}`,
			signatureHeader: d2.signature,
			signatureValid: true,
			requestHeaders: { "x-hub-signature-256": d2.signature },
			rawBody: notEnvelope,
			payload: {
				validationIssues: issues.error?.flatten(),
				bodyHash: d2.sha256,
			},
			traceId: expect.any(String),
		});
		expect(state.jobs).toHaveLength(0);
		expect(eventsFor(d2.sha256)[0]).toMatchObject({
			event: "ingest.recorded",
			outcome: "invalid_payload",
			source: "whatsapp",
		});

		// Without a verified workspace the same body is a mismatch: nothing stored.
		const unsigned = delivery({ body: `${notJson} `, signWith: a.secret });
		expect(await run(unsigned.message)).toEqual({
			outcome: "signature_mismatch",
			delete: true,
		});
		expect(eventsFor(unsigned.sha256)[0]).toMatchObject({
			reason: "no_secret",
		});
	});

	it("(h) transient DB errors → message kept; the redelivery records exactly once", async () => {
		const a = tenant();
		const d = delivery({ body: messagesBody(a), signWith: a.secret });

		state.failures.recordWebhookEvent.push(new Error("fetch failed"));
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(state.events).toHaveLength(0);

		state.failures.queueOutboxJob.push(
			new Error("queue outbox job: Connection terminated unexpectedly"),
		);
		expect(await run(d.message, 2)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(state.events).toHaveLength(1);
		expect(state.jobs).toHaveLength(0);

		state.failures.resolveWorkspaceSecret.push(secretReadTypeError());
		expect(await run(d.message, 3)).toEqual({
			outcome: "transient_error",
			delete: false,
		});

		expect(await run(d.message, 4)).toEqual({
			outcome: "recorded",
			delete: true,
		});
		expect(state.events).toHaveLength(1);
		expect(state.jobs).toHaveLength(1);
		expect(
			eventsFor(d.sha256).map((line) => [line.outcome, line.stage]),
		).toEqual([
			["transient_error", "record_webhook_event"],
			["transient_error", "queue_outbox_job"],
			["transient_error", "resolve_signature_secret"],
			["recorded", undefined],
		]);
	});

	it("(h) an unrelated outbox unique conflict stays retryable (api test parity)", async () => {
		const a = tenant();
		const d = delivery({ body: messagesBody(a), signWith: a.secret });
		state.failures.queueOutboxJob.push(
			new Error(
				'insert outbox job: duplicate key value violates unique constraint "some_other_unique_constraint" SQLSTATE 23505',
			),
		);
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
	});

	it("routes template lifecycle webhooks by WABA id, over a stale ?w= hint (api test parity)", async () => {
		const a = tenant();
		const d = delivery({
			body: templateStatusBody(a.wabaId),
			signWith: a.secret,
			hint: randomUUID(),
		});
		expect(await run(d.message)).toEqual({ outcome: "recorded", delete: true });
		expect(db.lookupWorkspaceByWabaId).toHaveBeenCalledWith(a.wabaId);
		expect(state.events[0]?.input).toMatchObject({
			topic: "message_template_status_update",
			wabaId: a.wabaId,
			phoneNumberId: undefined,
		});
		expect(state.events[0]?.workspaceId).toBe(a.workspaceId);
	});

	it("(D-7 c) entries with A's phone and B's phone, signed by A with ?w=A → routing_conflict, no row, kept", async () => {
		const a = tenant();
		const b = tenant();
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				{
					id: a.wabaId,
					changes: [
						{
							field: "messages",
							value: {
								metadata: { phone_number_id: a.phoneNumberId },
								messages: [],
							},
						},
						{
							field: "messages",
							value: {
								metadata: { phone_number_id: b.phoneNumberId },
								messages: [],
							},
						},
					],
				},
			],
		});
		const d = delivery({ body, signWith: a.secret, hint: a.workspaceId });
		const result = await run(d.message);
		// The secret is still chosen as the api does (no unambiguous phone → ?w=).
		expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
			"webhook-signing-secret",
			a.workspaceId,
		);
		expect(result.delete).toBe(false);
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(db.queueOutboxJob).not.toHaveBeenCalled();
		expect(result.outcome).toBe("routing_conflict");
	});

	it("non-canonical UTF-8 (BOM) signed over the bytes → definitive mismatch before any lookup, deleted", async () => {
		const a = tenant();
		const bytes = Buffer.concat([
			Buffer.from([0xef, 0xbb, 0xbf]),
			Buffer.from(messagesBody(a), "utf8"),
		]);
		const d = delivery({ body: bytes, signature: signBytes(bytes, a.secret) });
		expect(await run(d.message)).toEqual({
			outcome: "signature_mismatch",
			delete: true,
		});
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			reason: "non_canonical_body",
			action: "delete",
		});
		expect(db.lookupWorkspaceByPhoneNumberId).not.toHaveBeenCalled();
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
	});

	it("missing signature metadata → definitive mismatch, deleted without lookups; bad source metadata → kept; an invalid message → deleted", async () => {
		const a = tenant();
		const unsigned = delivery({ body: messagesBody(a) });
		expect(await run(unsigned.message)).toEqual({
			outcome: "signature_mismatch",
			delete: true,
		});
		expect(eventsFor(unsigned.sha256)[0]).toMatchObject({
			reason: "missing_signature",
			action: "delete",
		});
		expect(db.lookupWorkspaceByPhoneNumberId).not.toHaveBeenCalled();

		const badSource = delivery({
			body: messagesBody(a),
			signWith: a.secret,
			source: "telegram",
		});
		expect(await run(badSource.message)).toEqual({
			outcome: "invalid_metadata",
			delete: false,
		});

		expect(await run("not a message")).toEqual({
			outcome: "invalid_message",
			delete: true,
		});
		expect(
			await run(JSON.stringify({ s3Key: "elsewhere/x.json", sha256: "z" })),
		).toEqual({ outcome: "invalid_message", delete: true });
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
	});

	it("(D-6 P2) A signs a body naming B's phone id with ?w=A and B's phone lookup fails (error) → no row in B, no job, kept", async () => {
		const a = tenant();
		const b = tenant();
		const d = delivery({
			body: messagesBody(b),
			signWith: a.secret,
			hint: a.workspaceId,
		});
		db.lookupWorkspaceByPhoneNumberId.mockResolvedValueOnce({ kind: "error" });
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(db.queueOutboxJob).not.toHaveBeenCalled();
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			event: "ingest.failed",
			outcome: "transient_error",
			stage: "resolve_workspace",
			reason: "unresolved_routing_id",
			lookup: "error",
			action: "keep",
		});
		// Healthy redelivery: B's secret decides → mismatch, still nothing in B.
		expect(await run(d.message, 2)).toEqual({
			outcome: "signature_mismatch",
			delete: false,
		});
		expect(state.events).toHaveLength(0);
		expect(state.jobs).toHaveLength(0);
	});

	it("(D-6 P2b) A signs a template body naming only B's WABA with ?w=A and the WABA lookup fails (error) → no row in B, no job, kept", async () => {
		const a = tenant();
		const b = tenant();
		const d = delivery({
			body: templateStatusBody(b.wabaId),
			signWith: a.secret,
			hint: a.workspaceId,
		});
		db.lookupWorkspaceByWabaId.mockResolvedValueOnce({ kind: "error" });
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(state.events).toHaveLength(0);
		expect(state.jobs).toHaveLength(0);
	});

	it("(D-6 P1) a genuine delivery whose phone lookup fails (error) is kept, and its redelivery records it", async () => {
		const x = tenant();
		const d = delivery({ body: messagesBody(x), signWith: x.secret });
		db.lookupWorkspaceByPhoneNumberId.mockResolvedValueOnce({ kind: "error" });
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(await run(d.message, 2)).toEqual({
			outcome: "recorded",
			delete: true,
		});
		expect(state.events).toHaveLength(1);
		expect(state.jobs).toHaveLength(1);
	});

	it("(D-6 P1) PostgREST outage shapes (HTTP 503, closed port), with and without ?w=: every genuine delivery is kept, then recorded once", async () => {
		const x = tenant();
		const deliveries: Delivery[] = [];
		for (const outage of ["http_503", "closed_port"] as const) {
			for (const hint of [undefined, x.workspaceId]) {
				state.outage = outage;
				const d = delivery({
					body: messagesBody(x),
					signWith: x.secret,
					hint,
				});
				deliveries.push(d);
				expect(await run(d.message)).toEqual({
					outcome: "transient_error",
					delete: false,
				});
			}
		}
		expect(state.events).toHaveLength(0);
		state.outage = null;
		for (const d of deliveries) {
			expect(await run(d.message, 2)).toEqual({
				outcome: "recorded",
				delete: true,
			});
		}
		expect(state.events).toHaveLength(4);
		expect(state.jobs).toHaveLength(4);
	});

	it("(D-6 P1b) the secret lookup's TypeError is transient (kept), never no_secret; the ?w= hint is lowercased", async () => {
		const x = tenant();
		const d = delivery({
			body: accountUpdateBody(),
			signWith: x.secret,
			hint: x.workspaceId.toUpperCase(),
		});
		state.failures.resolveWorkspaceSecret.push(secretReadTypeError());
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
			"webhook-signing-secret",
			x.workspaceId,
		);
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			stage: "resolve_signature_secret",
			error: "TypeError",
			action: "keep",
		});
		state.failures.resolveWorkspaceSecret.push(
			productionError("vault_rpc_error: upstream connect error"),
		);
		expect(await run(d.message, 2)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
	});

	it("(D-6 P1c) X's phone id + X's template WABA with a failed WABA lookup → transient, kept; the redelivery records it", async () => {
		const x = tenant();
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				...JSON.parse(templateStatusBody(x.wabaId)).entry,
				...JSON.parse(messagesBody(x)).entry,
			],
		});
		const d = delivery({ body, signWith: x.secret });
		db.lookupWorkspaceByWabaId.mockResolvedValueOnce({ kind: "error" });
		expect(await run(d.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			stage: "verify_routing",
			reason: "unresolved_routing_id",
			lookup: "error",
			action: "keep",
		});
		expect(await run(d.message, 2)).toEqual({
			outcome: "recorded",
			delete: true,
		});
	});

	it("(D-6) the row's workspace must equal the verified one before a job is queued (dedupe key is global)", async () => {
		const a = tenant();
		const b = tenant();
		const d = delivery({ body: messagesBody(a), signWith: a.secret });
		const existing = randomUUID();
		state.events.push({
			id: existing,
			workspaceId: b.workspaceId,
			input: { source: "meta", dedupeKey: `meta:${d.sha256}`, payload: {} },
		});
		expect(await run(d.message)).toEqual({
			outcome: "routing_conflict",
			delete: false,
		});
		expect(db.queueOutboxJob).not.toHaveBeenCalled();
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			event: "ingest.signature_mismatch",
			stage: "verify_row_workspace",
			reason: "row_workspace",
			workspaceId: a.workspaceId,
			rowWorkspaceId: b.workspaceId,
			webhookEventId: existing,
			action: "keep",
		});
	});

	it("verdicts that need no lookup are deleted: no ids and no ?w= (hosted), or the self-hosted platform secret alone", async () => {
		const a = tenant();
		const nothing = delivery({ body: accountUpdateBody(), signWith: a.secret });
		expect(await run(nothing.message)).toEqual({
			outcome: "signature_mismatch",
			delete: true,
		});
		expect(eventsFor(nothing.sha256)[0]).toMatchObject({
			reason: "no_secret",
			action: "delete",
		});

		process.env.SELF_HOSTED = "true";
		process.env.WEBHOOK_SIGNATURE_SECRET = secret();
		const wrongKey = delivery({
			body: accountUpdateBody(),
			signWith: a.secret,
		});
		expect(await run(wrongKey.message)).toEqual({
			outcome: "signature_mismatch",
			delete: true,
		});
		expect(eventsFor(wrongKey.sha256)[0]).toMatchObject({
			reason: "signature_invalid",
			action: "delete",
		});
		expect(db.lookupWorkspaceByPhoneNumberId).not.toHaveBeenCalled();
		expect(db.lookupWorkspaceByWabaId).not.toHaveBeenCalled();
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
	});

	it("(D-7 a) A's phone in entry 1 + a template-status entry 2 with V's WABA, signed by A → kept, no row in V, no job", async () => {
		const a = tenant();
		const v = tenant();
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				phoneEntry(a.wabaId, a.phoneNumberId),
				...JSON.parse(templateStatusBody(v.wabaId)).entry,
			],
		});
		const d = delivery({ body, signWith: a.secret, hint: a.workspaceId });
		const result = await run(d.message);
		expect(result.delete).toBe(false);
		expect(
			state.events.filter((e) => e.workspaceId === v.workspaceId),
		).toHaveLength(0);
		expect(state.events).toHaveLength(0);
		expect(state.jobs).toHaveLength(0);
		expect(result.outcome).toBe("routing_conflict");
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			event: "ingest.signature_mismatch",
			reason: "foreign_routing_id",
			workspaceId: a.workspaceId,
			action: "keep",
		});
	});

	it("(D-7 b) one entry with A's phone and V's WABA id, signed by A → kept, no row, no job", async () => {
		const a = tenant();
		const v = tenant();
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [phoneEntry(v.wabaId, a.phoneNumberId)],
		});
		const d = delivery({ body, signWith: a.secret });
		const result = await run(d.message);
		expect(result.delete).toBe(false);
		expect(state.events).toHaveLength(0);
		expect(state.jobs).toHaveLength(0);
		expect(result.outcome).toBe("routing_conflict");
	});

	it("(D-7 d, e) A's phone + A's WABA, and several entries that are all A's → accepted", async () => {
		const a = tenant();
		const single = delivery({ body: messagesBody(a), signWith: a.secret });
		expect(await run(single.message)).toEqual({
			outcome: "recorded",
			delete: true,
		});

		const several = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				...JSON.parse(messagesBody(a)).entry,
				phoneEntry(a.wabaId, a.phoneNumberId),
				...JSON.parse(templateStatusBody(a.wabaId)).entry,
			],
		});
		const many = delivery({ body: several, signWith: a.secret });
		expect(await run(many.message)).toEqual({
			outcome: "recorded",
			delete: true,
		});
		expect(state.events).toHaveLength(2);
		expect(state.events.every((e) => e.workspaceId === a.workspaceId)).toBe(
			true,
		);
		expect(state.jobs).toHaveLength(2);
	});

	it("(D-7 f) a WABA-only template status: A's signed by A → accepted; V's signed by A → rejected; A's then V's → rejected", async () => {
		const a = tenant();
		const v = tenant();
		const own = delivery({
			body: templateStatusBody(a.wabaId),
			signWith: a.secret,
		});
		expect(await run(own.message)).toEqual({
			outcome: "recorded",
			delete: true,
		});

		const foreign = delivery({
			body: templateStatusBody(v.wabaId),
			signWith: a.secret,
			hint: a.workspaceId,
		});
		expect(await run(foreign.message)).toEqual({
			outcome: "signature_mismatch",
			delete: false,
		});

		const both = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				...JSON.parse(templateStatusBody(a.wabaId)).entry,
				...JSON.parse(templateStatusBody(v.wabaId)).entry,
			],
		});
		const mixed = delivery({ body: both, signWith: a.secret });
		const result = await run(mixed.message);
		expect(result.delete).toBe(false);
		expect(state.events).toHaveLength(1);
		expect(state.jobs).toHaveLength(1);
		expect(result.outcome).toBe("routing_conflict");
	});

	it("(D-7 g) an unknown phone, or an unknown WABA in another entry (lookup undefined) → transient, kept, no row", async () => {
		const a = tenant();
		const unknownPhone = `6${Date.now()}`;
		forbidden.add(unknownPhone);
		const phone = delivery({
			body: messagesBody({ phoneNumberId: unknownPhone, wabaId: a.wabaId }),
			signWith: a.secret,
			hint: a.workspaceId,
		});
		expect(await run(phone.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});

		const unknownWaba = `5${Date.now()}`;
		forbidden.add(unknownWaba);
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				...JSON.parse(messagesBody(a)).entry,
				{ id: unknownWaba, changes: [] },
			],
		});
		const waba = delivery({ body, signWith: a.secret });
		const result = await run(waba.message);
		expect(result.delete).toBe(false);
		expect(state.events).toHaveLength(0);
		expect(result).toEqual({ outcome: "transient_error", delete: false });
		expect(eventsFor(waba.sha256)[0]).toMatchObject({
			stage: "verify_routing",
			reason: "unresolved_routing_id",
			lookup: "not_found",
		});
	});

	it("(D-7 cap) more distinct phone + WABA ids than MAX_ROUTING_IDS → routing_conflict before any per-id lookup, kept", async () => {
		const a = tenant();
		const extra = Array.from({ length: MAX_ROUTING_IDS }, (_, index) => ({
			id: `4${index}${Date.now()}`,
			changes: [],
		}));
		for (const entry of extra) forbidden.add(entry.id);
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [...JSON.parse(messagesBody(a)).entry, ...extra],
		});
		const d = delivery({ body, signWith: a.secret });
		const result = await run(d.message);
		expect(result.delete).toBe(false);
		expect(state.events).toHaveLength(0);
		expect(result.outcome).toBe("routing_conflict");
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			reason: "too_many_routing_ids",
		});
		expect(db.lookupWorkspaceByWabaId).not.toHaveBeenCalled();
	});

	it("(D-7 pin a) the topic row is pinned to the verified workspace whenever it carries a phone or WABA id and lands on its channel; never without one, never for invalid rows", async () => {
		const a = tenant();
		const phoneAndTemplate = () =>
			JSON.stringify({
				object: "whatsapp_business_account",
				entry: [
					...JSON.parse(templateStatusBody(a.wabaId)).entry,
					...JSON.parse(messagesBody(a)).entry,
				],
			});
		const cases = [
			{ body: messagesBody(a), phone: a.phoneNumberId, waba: undefined },
			{
				body: messagesBody(a),
				hint: a.workspaceId,
				phone: a.phoneNumberId,
				waba: undefined,
			},
			{ body: templateStatusBody(a.wabaId), phone: undefined, waba: a.wabaId },
			{
				body: phoneAndTemplate(),
				hint: a.workspaceId,
				phone: a.phoneNumberId,
				waba: a.wabaId,
			},
		];
		for (const c of cases) {
			const d = delivery({ body: c.body, signWith: a.secret, hint: c.hint });
			expect(await run(d.message)).toEqual({
				outcome: "recorded",
				delete: true,
			});
			expect(db.recordWebhookEvent.mock.lastCall?.[0]).toMatchObject({
				workspaceId: a.workspaceId,
				phoneNumberId: c.phone,
				wabaId: c.waba,
			});
			expect(state.events.at(-1)).toMatchObject({
				workspaceId: a.workspaceId,
				channelId: a.channelId,
			});
		}
		expect(state.events).toHaveLength(cases.length);
		expect(state.jobs).toHaveLength(cases.length);

		// An account_update on A's WABA (entry.id, no waba_info): since #1667 the
		// account-level WABA routes it, pinned to A like the api.
		const accountOnWaba = delivery({
			body: accountUpdateBody(a.wabaId),
			signWith: a.secret,
			hint: a.workspaceId,
		});
		expect(await run(accountOnWaba.message)).toEqual({
			outcome: "recorded",
			delete: true,
		});
		expect(db.recordWebhookEvent.mock.lastCall?.[0]).toMatchObject({
			workspaceId: a.workspaceId,
			phoneNumberId: undefined,
			wabaId: a.wabaId,
		});

		// Neither a phone nor a routing WABA: a field that is neither account-
		// level nor template lifecycle, on A's entry id (?w=A). Not pinned, as
		// in the api; the adapter cannot place it → kept (api: 503).
		const account = delivery({
			body: JSON.stringify({
				object: "whatsapp_business_account",
				entry: [
					{
						id: a.wabaId,
						changes: [{ field: "flows", value: { event: "FLOW_STATUS" } }],
					},
				],
			}),
			signWith: a.secret,
			hint: a.workspaceId,
		});
		expect(await run(account.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.recordWebhookEvent.mock.lastCall?.[0]).toMatchObject({
			payload: JSON.parse(account.bytes.toString("utf8")),
			phoneNumberId: undefined,
			wabaId: undefined,
		});
		expect(
			db.recordWebhookEvent.mock.lastCall?.[0].workspaceId,
		).toBeUndefined();

		// Invalid rows carry no routing input: never pinned (kept → DLQ).
		const notJson = delivery({
			body: `{"object": "whatsapp_business_account", ${randomUUID()}`,
			signWith: a.secret,
			hint: a.workspaceId,
		});
		const notEnvelope = delivery({
			body: JSON.stringify({
				object: "whatsapp_business_account",
				entry: [{ id: 42, changes: [] }],
			}),
			signWith: a.secret,
			hint: a.workspaceId,
		});
		for (const [d, topic] of [
			[notJson, "invalid_json"],
			[notEnvelope, "invalid_payload"],
		] as const) {
			expect(await run(d.message)).toEqual({
				outcome: "transient_error",
				delete: false,
			});
			expect(db.recordWebhookEvent.mock.lastCall?.[0].topic).toBe(topic);
			expect(
				db.recordWebhookEvent.mock.lastCall?.[0].workspaceId,
			).toBeUndefined();
		}
		// The pinned cases plus the account_update on A's WABA.
		expect(state.events).toHaveLength(cases.length + 1);
	});

	it("(D-7 pin b) routing flips between the processor's check and the write → the pinned adapter refuses: no event in V, no job, kept; the redelivery is a mismatch", async () => {
		const write = db.recordWebhookEvent.getMockImplementation();
		if (!write) throw new Error("the fake has no recordWebhookEvent");
		for (const routedBy of ["waba", "phone"] as const) {
			const a = tenant();
			const v = tenant();
			// A's template status (routed by A's WABA) or A's message (by A's
			// phone), signed by A, no ?w=. When the write starts, V's channel is the
			// active one (phone: channel-based routing; routing rows cannot move).
			const d =
				routedBy === "waba"
					? delivery({ body: templateStatusBody(a.wabaId), signWith: a.secret })
					: delivery({ body: messagesBody(a), signWith: a.secret });
			db.recordWebhookEvent.mockImplementationOnce(async (input) => {
				if (routedBy === "waba") state.wabaRouting.set(a.wabaId, v.workspaceId);
				else state.phoneRouting.set(a.phoneNumberId, v.workspaceId);
				return write(input);
			});
			const result = await run(d.message);
			expect(
				state.events.filter((event) => event.workspaceId === v.workspaceId),
				routedBy,
			).toHaveLength(0);
			expect(result, routedBy).toEqual({
				outcome: "transient_error",
				delete: false,
			});
			expect(eventsFor(d.sha256)[0], routedBy).toMatchObject({
				outcome: "transient_error",
				stage: "record_webhook_event",
				action: "keep",
				errorDetail: expect.stringContaining(
					"different workspace than the verified one",
				),
			});
			// The redelivery sees the new owner: V's secret decides → mismatch, kept.
			expect(await run(d.message, 2), routedBy).toEqual({
				outcome: "signature_mismatch",
				delete: false,
			});
		}
		expect(state.events).toHaveLength(0);
		expect(state.jobs).toHaveLength(0);
	});

	it("(N-A) a lookup error is transient in every mode: self-hosted, with and without ?w=, kept, no secret read, nothing stored; healthy redeliveries decide", async () => {
		process.env.SELF_HOSTED = "true";
		const platform = secret();
		process.env.WEBHOOK_SIGNATURE_SECRET = platform;
		const x = tenant();
		const v = tenant();
		const cases = [
			{ body: messagesBody(x), signWith: x.secret, hint: undefined },
			{ body: messagesBody(x), signWith: x.secret, hint: x.workspaceId },
			// Review pr-1652 item 7: platform-signed, naming V's phone.
			{ body: messagesBody(v), signWith: platform, hint: undefined },
			{
				body: templateStatusBody(x.wabaId),
				signWith: x.secret,
				hint: x.workspaceId,
				waba: true,
			},
		];
		const kept: Delivery[] = [];
		for (const c of cases) {
			const d = delivery({ body: c.body, signWith: c.signWith, hint: c.hint });
			const lookup = c.waba
				? db.lookupWorkspaceByWabaId
				: db.lookupWorkspaceByPhoneNumberId;
			lookup.mockResolvedValueOnce({ kind: "error" });
			expect(await run(d.message)).toEqual({
				outcome: "transient_error",
				delete: false,
			});
			expect(eventsFor(d.sha256)[0]).toMatchObject({
				stage: "resolve_workspace",
				reason: "unresolved_routing_id",
				lookup: "error",
				action: "keep",
			});
			kept.push(d);
		}
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		// The deprecated swallowing wrappers are never used.
		expect(db.resolveWorkspaceByPhoneNumberId).not.toHaveBeenCalled();
		expect(db.resolveWorkspaceByWabaId).not.toHaveBeenCalled();

		const healed = [];
		for (const d of kept) healed.push(await run(d.message, 2));
		expect(healed).toEqual([
			{ outcome: "recorded", delete: true },
			{ outcome: "recorded", delete: true },
			// V's own secret decides, not the platform secret.
			{ outcome: "signature_mismatch", delete: false },
			{ outcome: "recorded", delete: true },
		]);
		expect(state.events).toHaveLength(3);
		expect(state.events.every((e) => e.workspaceId === x.workspaceId)).toBe(
			true,
		);
	});

	it("(N-A) self-hosted not_found keeps the api's fallback: the ?w= hint's secret (then D-7 stops the unknown id), else the platform secret (unpinned)", async () => {
		process.env.SELF_HOSTED = "true";
		const platform = secret();
		process.env.WEBHOOK_SIGNATURE_SECRET = platform;
		const x = tenant();
		const unknownPhone = `3${Date.now()}`;
		forbidden.add(unknownPhone);

		const hinted = delivery({
			body: messagesBody({ phoneNumberId: unknownPhone, wabaId: x.wabaId }),
			signWith: x.secret,
			hint: x.workspaceId,
		});
		expect(await run(hinted.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
			"webhook-signing-secret",
			x.workspaceId,
		);
		expect(eventsFor(hinted.sha256)[0]).toMatchObject({
			stage: "verify_routing",
			reason: "unresolved_routing_id",
			lookup: "not_found",
		});
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();

		db.resolveWorkspaceSecret.mockClear();
		const platformSigned = delivery({
			body: messagesBody({ phoneNumberId: unknownPhone, wabaId: x.wabaId }),
			signWith: platform,
		});
		expect(await run(platformSigned.message)).toEqual({
			outcome: "transient_error",
			delete: false,
		});
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).toHaveBeenCalledTimes(1);
		expect(db.recordWebhookEvent.mock.lastCall?.[0]).toMatchObject({
			phoneNumberId: unknownPhone,
			signatureValid: true,
		});
		expect(
			db.recordWebhookEvent.mock.lastCall?.[0].workspaceId,
		).toBeUndefined();
		expect(eventsFor(platformSigned.sha256)[0]).toMatchObject({
			stage: "record_webhook_event",
		});
		expect(state.events).toHaveLength(0);
	});

	it("(N-C M11/M19/M20) malformed routing ids → routing_conflict / malformed_routing_id, kept, nothing stored", async () => {
		const a = tenant();
		const v = tenant();
		const [messagesChange] = JSON.parse(messagesBody(a)).entry[0].changes;
		const [templateChange] = JSON.parse(templateStatusBody(a.wabaId)).entry[0]
			.changes;
		const cases = [
			{
				name: "a numeric phone id in a second change, ?w=A",
				hint: a.workspaceId,
				entry: [
					{
						id: a.wabaId,
						changes: [
							messagesChange,
							{
								field: "messages",
								value: {
									metadata: { phone_number_id: Number(v.phoneNumberId) },
								},
							},
						],
					},
				],
			},
			{
				name: "a numeric-only phone id",
				hint: undefined,
				entry: [
					{
						id: a.wabaId,
						changes: [
							{
								field: "messages",
								value: {
									metadata: { phone_number_id: Number(a.phoneNumberId) },
									statuses: [],
								},
							},
						],
					},
				],
			},
			{
				name: 'an "" entry id carrying a template change',
				hint: undefined,
				entry: [
					{ id: a.wabaId, changes: [messagesChange] },
					{ id: "", changes: [templateChange] },
				],
			},
		];
		for (const c of cases) {
			const d = delivery({
				body: JSON.stringify({
					object: "whatsapp_business_account",
					entry: c.entry,
				}),
				signWith: a.secret,
				hint: c.hint,
			});
			expect(await run(d.message), c.name).toEqual({
				outcome: "routing_conflict",
				delete: false,
			});
			expect(eventsFor(d.sha256)[0], c.name).toMatchObject({
				event: "ingest.signature_mismatch",
				stage: "verify_routing",
				reason: "malformed_routing_id",
				workspaceId: a.workspaceId,
				action: "keep",
			});
		}
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
		expect(state.events).toHaveLength(0);
		expect(state.jobs).toHaveLength(0);
	});

	it("(N-C M2) self-hosted: a platform-secret mismatch after a not_found lookup is kept (a lookup took part)", async () => {
		process.env.SELF_HOSTED = "true";
		process.env.WEBHOOK_SIGNATURE_SECRET = secret();
		tenant();
		const unknownPhone = `2${Date.now()}`;
		forbidden.add(unknownPhone);
		const d = delivery({
			body: messagesBody({ phoneNumberId: unknownPhone, wabaId: "waba-x" }),
			signWith: secret(),
		});
		expect(await run(d.message)).toEqual({
			outcome: "signature_mismatch",
			delete: false,
		});
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			reason: "signature_invalid",
			action: "keep",
		});
		expect(db.lookupWorkspaceByPhoneNumberId).toHaveBeenCalledWith(
			unknownPhone,
		);
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
	});

	it("(N-C M26) hosted: WEBHOOK_SIGNATURE_SECRET is never used; a platform-signed body with nothing to resolve → no_secret, deleted, nothing stored", async () => {
		const platform = secret();
		process.env.WEBHOOK_SIGNATURE_SECRET = platform;
		tenant();
		const d = delivery({ body: accountUpdateBody(), signWith: platform });
		expect(await run(d.message)).toEqual({
			outcome: "signature_mismatch",
			delete: true,
		});
		expect(eventsFor(d.sha256)[0]).toMatchObject({
			reason: "no_secret",
			action: "delete",
		});
		expect(db.resolveWorkspaceSecret).not.toHaveBeenCalled();
		expect(db.recordWebhookEvent).not.toHaveBeenCalled();
	});

	it("(N-C M8) each phone and WABA id is looked up once per message (steps 6 and 9 share the result), and again for the next message", async () => {
		const a = tenant();
		const body = JSON.stringify({
			object: "whatsapp_business_account",
			entry: [
				...JSON.parse(templateStatusBody(a.wabaId)).entry,
				...JSON.parse(messagesBody(a)).entry,
			],
		});
		const d = delivery({ body, signWith: a.secret });
		expect(await run(d.message)).toEqual({ outcome: "recorded", delete: true });
		expect(db.lookupWorkspaceByPhoneNumberId.mock.calls).toEqual([
			[a.phoneNumberId],
		]);
		expect(db.lookupWorkspaceByWabaId.mock.calls).toEqual([[a.wabaId]]);

		const template = delivery({
			body: templateStatusBody(a.wabaId),
			signWith: a.secret,
		});
		expect(await run(template.message)).toEqual({
			outcome: "recorded",
			delete: true,
		});
		expect(db.lookupWorkspaceByWabaId.mock.calls).toEqual([
			[a.wabaId],
			[a.wabaId],
		]);

		// A redelivery is a new message: looked up again (routing may change).
		expect(await run(d.message, 2)).toEqual({
			outcome: "duplicate",
			delete: true,
		});
		expect(db.lookupWorkspaceByPhoneNumberId).toHaveBeenCalledTimes(2);
		expect(db.lookupWorkspaceByWabaId).toHaveBeenCalledTimes(3);
	});

	describe("(#1667) account-level webhooks route by WABA: account_update by value.waba_info.waba_id", () => {
		const businessId = () => {
			const id = syntheticBusinessId();
			forbidden.add(id);
			return id;
		};

		it("MM_LITE_TERMS_SIGNED (business id in entry.id) → A's workspace by waba_info; the business id is never looked up; pinned row + job", async () => {
			const a = tenant();
			const business = businessId();
			const body = mmTermsSignedBody({
				businessId: business,
				wabaId: a.wabaId,
			});
			// No ?w= hint: only the waba_info WABA can choose A's secret.
			const d = delivery({ body, signWith: a.secret });

			expect(await run(d.message)).toEqual({
				outcome: "recorded",
				delete: true,
			});
			expect(db.lookupWorkspaceByWabaId.mock.calls).toEqual([[a.wabaId]]);
			expect(db.lookupWorkspaceByPhoneNumberId).not.toHaveBeenCalled();
			expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
				"webhook-signing-secret",
				a.workspaceId,
			);
			expect(state.events).toHaveLength(1);
			expect(state.events[0]).toMatchObject({
				workspaceId: a.workspaceId,
				channelId: a.channelId,
			});
			expect(state.events[0].input).toMatchObject({
				topic: "account_update",
				workspaceId: a.workspaceId,
				phoneNumberId: undefined,
				wabaId: a.wabaId,
			});
			expect(state.jobs).toHaveLength(1);
			expect(state.jobs[0].input).toMatchObject({
				jobType: "process_webhook_event",
				workspaceId: a.workspaceId,
			});
		});

		it("with ?w=A the business entry.id no longer keeps it in the queue (D-7 checks waba_info, not entry.id)", async () => {
			const a = tenant();
			const d = delivery({
				body: mmTermsSignedBody({ businessId: businessId(), wabaId: a.wabaId }),
				signWith: a.secret,
				hint: a.workspaceId,
			});
			expect(await run(d.message)).toEqual({
				outcome: "recorded",
				delete: true,
			});
			expect(db.lookupWorkspaceByWabaId.mock.calls).toEqual([[a.wabaId]]);
		});

		it("waba_info names V's WABA but A signed it → V's secret fails: kept, nothing stored in either workspace", async () => {
			const a = tenant();
			const v = tenant();
			const d = delivery({
				body: mmTermsSignedBody({ businessId: businessId(), wabaId: v.wabaId }),
				signWith: a.secret,
				hint: a.workspaceId,
			});
			expect(await run(d.message)).toEqual({
				outcome: "signature_mismatch",
				delete: false,
			});
			expect(db.resolveWorkspaceSecret).toHaveBeenCalledWith(
				"webhook-signing-secret",
				v.workspaceId,
			);
			expect(state.events).toHaveLength(0);
			expect(state.jobs).toHaveLength(0);
		});

		it("A's phone batch + an account_update naming V's WABA, signed by A → routing_conflict (the api's verify_waba_owner)", async () => {
			const a = tenant();
			const v = tenant();
			const body = JSON.stringify({
				object: "whatsapp_business_account",
				entry: [
					...JSON.parse(messagesBody(a)).entry,
					...JSON.parse(
						mmTermsSignedBody({ businessId: businessId(), wabaId: v.wabaId }),
					).entry,
				],
			});
			const d = delivery({ body, signWith: a.secret });
			expect(await run(d.message)).toEqual({
				outcome: "routing_conflict",
				delete: false,
			});
			expect(eventsFor(d.sha256)[0]).toMatchObject({
				stage: "verify_routing",
				reason: "foreign_routing_id",
			});
			expect(state.events).toHaveLength(0);
		});

		it("a waba_info lookup error is transient (kept) and the redelivery records it", async () => {
			const a = tenant();
			const d = delivery({
				body: mmTermsSignedBody({ businessId: businessId(), wabaId: a.wabaId }),
				signWith: a.secret,
			});
			db.lookupWorkspaceByWabaId.mockResolvedValueOnce({ kind: "error" });
			expect(await run(d.message)).toEqual({
				outcome: "transient_error",
				delete: false,
			});
			expect(state.events).toHaveLength(0);
			expect(await run(d.message, 2)).toEqual({
				outcome: "recorded",
				delete: true,
			});
		});

		it("account-level routing applies only without a phone id: a messages batch with an account_alerts change keeps routing by its phone", async () => {
			const a = tenant();
			const body = JSON.stringify({
				object: "whatsapp_business_account",
				entry: [
					...JSON.parse(messagesBody(a)).entry,
					{
						id: a.wabaId,
						changes: [
							{ field: "account_alerts", value: { entity_type: "WABA" } },
						],
					},
				],
			});
			const d = delivery({ body, signWith: a.secret });
			expect(await run(d.message)).toEqual({
				outcome: "recorded",
				delete: true,
			});
			expect(state.events[0].input).toMatchObject({
				workspaceId: a.workspaceId,
				phoneNumberId: a.phoneNumberId,
				wabaId: undefined,
			});
		});

		it("only account_update skips entry.id: waba_info on account_alerts still checks its entry.id (unknown → kept)", async () => {
			const a = tenant();
			const unknownEntryId = businessId();
			const body = JSON.stringify({
				object: "whatsapp_business_account",
				entry: [
					{
						id: unknownEntryId,
						changes: [
							{
								field: "account_alerts",
								value: { waba_info: { waba_id: a.wabaId } },
							},
						],
					},
				],
			});
			const d = delivery({ body, signWith: a.secret });
			expect(await run(d.message)).toEqual({
				outcome: "transient_error",
				delete: false,
			});
			expect(eventsFor(d.sha256)[0]).toMatchObject({
				stage: "verify_routing",
				reason: "unresolved_routing_id",
				lookup: "not_found",
			});
			expect(db.lookupWorkspaceByWabaId).toHaveBeenCalledWith(unknownEntryId);
			expect(state.events).toHaveLength(0);
		});

		it("two different account-level WABAs (ambiguous) route nothing: no secret without ?w=, deleted", async () => {
			const a = tenant();
			const b = tenant();
			const body = JSON.stringify({
				object: "whatsapp_business_account",
				entry: [
					...JSON.parse(
						mmTermsSignedBody({ businessId: businessId(), wabaId: a.wabaId }),
					).entry,
					...JSON.parse(
						mmTermsSignedBody({ businessId: businessId(), wabaId: b.wabaId }),
					).entry,
				],
			});
			const d = delivery({ body, signWith: a.secret });
			expect(await run(d.message)).toEqual({
				outcome: "signature_mismatch",
				delete: true,
			});
			expect(db.lookupWorkspaceByWabaId).not.toHaveBeenCalled();
			expect(state.events).toHaveLength(0);
		});
	});

	it("(i) log hygiene: no body, secret, signature, phone/WABA id or query string in any line of this file", () => {
		expect(logs.lines.length).toBeGreaterThan(20);
		for (const line of logs.lines) {
			for (const token of forbidden) {
				expect(line).not.toContain(token);
			}
			const parsed = JSON.parse(line) as { event?: string };
			expect(Object.values(QUEUE_LOG_EVENTS)).toContain(parsed.event);
		}
	});
});
