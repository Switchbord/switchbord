import { createHmac } from "node:crypto";
import {
	queueOutboxJob,
	recordWebhookEvent,
	resolveWorkspaceByPhoneNumberId,
} from "@repo/database";
import { afterEach, expect, test, vi } from "vitest";
import { POST } from "../app/webhooks/meta/route";

const rawBody = JSON.stringify({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-1",
			changes: [
				{
					field: "messages",
					value: {
						metadata: {
							phone_number_id: "12345",
							display_phone_number: "+15551234567",
						},
						contacts: [
							{
								profile: {
									name: "Ava Callahan",
								},
								wa_id: "+15551230001",
							},
						],
						messages: [
							{
								id: "wamid.abc123",
								from: "+15551230001",
								timestamp: "1711111111",
								type: "text",
								text: {
									body: "Hello from webhook",
								},
							},
						],
					},
				},
			],
		},
	],
});

afterEach(() => {
	delete process.env.WEBHOOK_SIGNATURE_SECRET;
});

test("rejects invalid webhook signatures when a secret is configured", async () => {
	process.env.WEBHOOK_SIGNATURE_SECRET = "super-secret";

	const response = await POST(
		new Request("http://localhost/webhooks/meta?w=ws-test", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": "sha256=invalid",
			},
			body: rawBody,
		}),
	);

	// Meta requires HTTP 200 for all webhook POSTs; non-200 triggers exponential retries.
	// Invalid signatures are recorded and surfaced via the response body, not status code.
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({
		accepted: false,
		reason: "invalid_signature",
		signatureValid: false,
	});
});

test("routes template lifecycle webhooks by WABA id", async () => {
	process.env.WEBHOOK_SIGNATURE_SECRET = "***";
	const templateBody = JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: "waba-template-1",
				changes: [
					{
						field: "message_template_status_update",
						value: {
							event: "APPROVED",
							message_template_id: "945137951451597",
							message_template_name: "futura_v10_inspiration_photos_b",
							message_template_language: "it",
						},
					},
				],
			},
		],
	});
	const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(templateBody).digest("hex")}`;

	const response = await POST(
		new Request("http://localhost/webhooks/meta?w=stale-workspace", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": signature,
			},
			body: templateBody,
		}),
	);

	expect(response.status).toBe(200);
	expect(vi.mocked(recordWebhookEvent).mock.calls.at(-1)?.[0]).toMatchObject({
		wabaId: "waba-template-1",
	});
});

test("does not pre-resolve a batched multi-phone webhook to the first phone number", async () => {
	process.env.WEBHOOK_SIGNATURE_SECRET = "***";
	vi.mocked(resolveWorkspaceByPhoneNumberId).mockClear();
	vi.mocked(recordWebhookEvent).mockClear();
	const batchedBody = JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: "waba-1",
				changes: [
					{
						field: "messages",
						value: { metadata: { phone_number_id: "111" }, messages: [] },
					},
					{
						field: "messages",
						value: { metadata: { phone_number_id: "222" }, messages: [] },
					},
				],
			},
		],
	});
	const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(batchedBody).digest("hex")}`;

	const response = await POST(
		new Request("http://localhost/webhooks/meta", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": signature,
			},
			body: batchedBody,
		}),
	);

	expect(response.status).toBe(200);
	expect(vi.mocked(resolveWorkspaceByPhoneNumberId)).not.toHaveBeenCalled();
	expect(vi.mocked(recordWebhookEvent)).toHaveBeenCalledTimes(1);
	expect(vi.mocked(recordWebhookEvent).mock.calls[0]?.[0]).toMatchObject({
		phoneNumberId: undefined,
	});
});

test("accepts valid webhook payloads and reports ingestion counts", async () => {
	process.env.WEBHOOK_SIGNATURE_SECRET = "super-secret";
	const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(rawBody).digest("hex")}`;

	const response = await POST(
		new Request("http://localhost/webhooks/meta?w=ws-test", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": signature,
			},
			body: rawBody,
		}),
	);

	expect(response.status).toBe(200);

	const payload = await response.json();

	expect(payload).toMatchObject({
		accepted: true,
		signatureValid: true,
		summary: {
			messageCount: 1,
			statusCount: 0,
		},
		webhookEventId: expect.any(String),
		outboxJobId: expect.any(String),
		requestId: expect.any(String),
	});
	expect(vi.mocked(recordWebhookEvent).mock.calls.at(-1)?.[0]).toMatchObject({
		workspaceId: "ws-test",
		phoneNumberId: "12345",
	});
});

test("passes callback workspace hint to webhook event recording when phone routing is stale", async () => {
	const testSecret = ["super", "secret"].join("-");
	process.env.WEBHOOK_SIGNATURE_SECRET = testSecret;
	vi.mocked(recordWebhookEvent).mockClear();
	vi.mocked(resolveWorkspaceByPhoneNumberId).mockResolvedValueOnce(undefined);
	const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(rawBody).digest("hex")}`;

	const response = await POST(
		new Request("http://localhost/webhooks/meta?w=gb-workspace", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": signature,
			},
			body: rawBody,
		}),
	);

	expect(response.status).toBe(200);
	expect(vi.mocked(recordWebhookEvent).mock.calls.at(-1)?.[0]).toMatchObject({
		workspaceId: "gb-workspace",
		phoneNumberId: "12345",
	});
});

test("keeps campaign responder draft bridge default-off during webhook ingestion", async () => {
	process.env.WEBHOOK_SIGNATURE_SECRET = "super-secret";
	vi.mocked(queueOutboxJob).mockClear();
	const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(rawBody).digest("hex")}`;

	const response = await POST(
		new Request("http://localhost/webhooks/meta?w=ws-test", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": signature,
			},
			body: rawBody,
		}),
	);

	expect(response.status).toBe(200);
	const queuedJobTypes = vi
		.mocked(queueOutboxJob)
		.mock.calls.map(([input]) => input.jobType);
	expect(queuedJobTypes).toContain("process_webhook_event");
	expect(queuedJobTypes).not.toContain("campaign.responder.draft");
});

test("treats duplicate process_webhook_event outbox job as idempotent webhook success", async () => {
	const testSecret = ["super", "secret"].join("-");
	process.env.WEBHOOK_SIGNATURE_SECRET = testSecret;
	vi.mocked(recordWebhookEvent).mockClear();
	vi.mocked(queueOutboxJob).mockClear();
	vi.mocked(recordWebhookEvent).mockResolvedValueOnce({
		id: "webhook-existing",
		source: "meta",
		topic: "messages",
		signatureValid: true,
		receivedAt: new Date().toISOString(),
		workspace_id: "ws-test",
		payload: {},
	} as never);
	vi.mocked(queueOutboxJob).mockRejectedValueOnce(
		new Error(
			'insert outbox job: duplicate key value violates unique constraint "outbox_jobs_workspace_id_dedupe_key_key"',
		),
	);
	const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(rawBody).digest("hex")}`;

		const response = await POST(
			new Request("http://localhost/webhooks/meta?w=ws-test", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-hub-signature-256": signature,
				},
				body: rawBody,
			}),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			accepted: true,
			webhookEventId: "webhook-existing",
			signatureValid: true,
		});
		expect(vi.mocked(queueOutboxJob).mock.calls[0]?.[0]).toMatchObject({
			jobType: "process_webhook_event",
			dedupeKey: "webhook:webhook-existing",
		});
		expect(
			logSpy.mock.calls.some((call) =>
				String(call[0]).includes('"event":"webhook.outbox_duplicate"'),
			),
		).toBe(true);
	} finally {
		logSpy.mockRestore();
	}
});

test("keeps unrelated outbox unique conflicts retryable", async () => {
	const testSecret = ["super", "secret"].join("-");
	process.env.WEBHOOK_SIGNATURE_SECRET = testSecret;
	vi.mocked(recordWebhookEvent).mockClear();
	vi.mocked(queueOutboxJob).mockClear();
	vi.mocked(recordWebhookEvent).mockResolvedValueOnce({
		id: "webhook-existing",
		source: "meta",
		topic: "messages",
		signatureValid: true,
		receivedAt: new Date().toISOString(),
		workspace_id: "ws-test",
		payload: {},
	} as never);
	vi.mocked(queueOutboxJob).mockRejectedValueOnce(
		new Error(
			'insert outbox job: duplicate key value violates unique constraint "some_other_unique_constraint" SQLSTATE 23505',
		),
	);
	const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(rawBody).digest("hex")}`;
		const response = await POST(
			new Request("http://localhost/webhooks/meta?w=ws-test", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-hub-signature-256": signature,
				},
				body: rawBody,
			}),
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			accepted: false,
			reason: "ingest_temporarily_unavailable",
			stage: "queue_outbox_job",
		});
	} finally {
		errSpy.mockRestore();
	}
});
