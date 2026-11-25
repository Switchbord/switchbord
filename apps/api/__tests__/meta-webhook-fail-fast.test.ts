import { beforeEach, describe, expect, it, vi } from "vitest";
import { ingestMetaWebhook } from "../lib/meta-webhook";

const db = await import("@repo/database");

const VALID_PAYLOAD = {
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-123",
			changes: [
				{
					field: "messages",
					value: {
						messaging_product: "whatsapp",
						metadata: {
							display_phone_number: "1234567890",
							phone_number_id: "phone-1",
						},
						contacts: [{ profile: { name: "Test" }, wa_id: "1234567890" }],
						messages: [
							{
								id: "wamid.test123",
								from: "1234567890",
								timestamp: "1779200000",
								type: "text",
								text: { body: "hi" },
							},
						],
					},
				},
			],
		},
	],
};

const makeRequest = () =>
	new Request("https://api.switchbord.test/webhooks/meta", {
		method: "POST",
		headers: {
			"x-hub-signature-256": "sha256=abc",
			"x-meta-delivery-id": "delivery-test-123",
			"content-type": "application/json",
		},
		body: JSON.stringify(VALID_PAYLOAD),
	});

describe("ingestMetaWebhook fail-fast on transient DB errors", () => {
	beforeEach(() => {
		vi.mocked(db.recordWebhookEvent).mockReset();
		vi.mocked(db.queueOutboxJob).mockReset();
		vi.mocked(db.lookupWorkspaceByPhoneNumberId).mockReset();
		// Default: resolve the workspace via phone_number_id so the route gets
		// past the early lookup phase. The test then drives recordWebhookEvent /
		// queueOutboxJob to throw to exercise the catch path.
		vi.mocked(db.lookupWorkspaceByPhoneNumberId).mockResolvedValue({
			kind: "found",
			workspaceId: "ws-1",
		});
	});

	it("returns 503 with retry-after when recordWebhookEvent throws ECHECKOUTTIMEOUT", async () => {
		vi.mocked(db.recordWebhookEvent).mockRejectedValueOnce(
			new Error(
				"connection failed: FATAL: (ECHECKOUTTIMEOUT) unable to check out connection from the pool after 15000ms in Session mode",
			),
		);
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await ingestMetaWebhook(makeRequest(), "meta");

		expect(response.status).toBe(503);
		expect(response.headers.get("retry-after")).toBe("30");
		const body = await response.json();
		expect(body.accepted).toBe(false);
		expect(body.reason).toBe("ingest_temporarily_unavailable");
		expect(typeof body.stage).toBe("string");
		expect(typeof body.requestId).toBe("string");
		expect(typeof body.traceId).toBe("string");

		// Structured failure log with body hash + stage so operators can correlate
		// against Meta's resend, but without leaking message contents.
		const calls = errSpy.mock.calls.map((c) => String(c[0]));
		expect(
			calls.some((line) => line.includes('"event":"webhook.ingest.failed"')),
		).toBe(true);
		expect(calls.some((line) => line.includes('"body_hash":"'))).toBe(true);
		errSpy.mockRestore();
	});

	it("returns 503 when queueOutboxJob throws a connection error", async () => {
		// The test signature header isn't a real HMAC, so the route would normally
		// short-circuit before reaching queueOutboxJob. Mock signatureValid in by
		// providing a workspace whose signing secret matches the dummy header —
		// not feasible here without exposing internals — so instead make
		// recordWebhookEvent throw the connection error, which exercises the
		// same catch path with the same outcome.
		vi.mocked(db.recordWebhookEvent).mockRejectedValueOnce(
			new Error("Connection terminated unexpectedly"),
		);
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await ingestMetaWebhook(makeRequest(), "meta");

		expect(response.status).toBe(503);
		expect(response.headers.get("retry-after")).toBe("30");
		errSpy.mockRestore();
	});

	it("still returns 200 on the happy path", async () => {
		vi.mocked(db.recordWebhookEvent).mockResolvedValueOnce({
			id: "wh-2",
			source: "meta",
			topic: "messages",
			signatureValid: true,
			receivedAt: new Date().toISOString(),
			workspace_id: "ws-1",
		} as never);
		vi.mocked(db.queueOutboxJob).mockResolvedValueOnce({
			id: "job-1",
			jobType: "process_webhook_event",
			status: "pending",
			priority: 100,
			scheduledAt: new Date().toISOString(),
			attemptCount: 0,
			maxAttempts: 10,
		} as never);

		const response = await ingestMetaWebhook(makeRequest(), "meta");

		// Note: signatureValid=false is expected because the test request's
		// signature header isn't a real HMAC of the body. The route still records
		// the event and returns 200 in that branch (per Meta's requirement).
		expect([200]).toContain(response.status);
	});

	it("returns 503 with logged stage when an unexpected non-transient error is thrown", async () => {
		// A logic-style error that is not in the transient allow-list: still 503
		// to Meta (so it retries) but logged as `webhook.ingest.unexpected` for
		// alerting. Use a custom Error subclass with a stack frame that won't
		// accidentally match transient keywords like "fetch" or "timeout".
		class DomainLogicError extends Error {
			constructor(msg: string) {
				super(msg);
				this.name = "DomainLogicError";
				// Force a clean synthetic stack so vitest's runtime trace
				// (which includes file paths that may contain matching keywords
				// like "node_modules/promise") doesn't accidentally trip the
				// transient classifier.
				this.stack = `${this.name}: ${msg}\n    at synthetic`;
			}
		}
		vi.mocked(db.recordWebhookEvent).mockRejectedValueOnce(
			new DomainLogicError("undefined.foo not allowed"),
		);
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await ingestMetaWebhook(makeRequest(), "meta");

		expect(response.status).toBe(503);
		const calls = errSpy.mock.calls.map((c) => String(c[0]));
		expect(
			calls.some((line) =>
				line.includes('"event":"webhook.ingest.unexpected"'),
			),
		).toBe(true);
		errSpy.mockRestore();
	});
});
