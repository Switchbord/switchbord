import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/v1/inbound-webhooks/[slug]/route";

const db = await import("@repo/database");

const makeRequest = (
	headers: Record<string, string> = {},
	url = "http://localhost/api/v1/inbound-webhooks/orders",
) =>
	new Request(url, {
		method: "POST",
		headers,
		body: JSON.stringify({ event: { id: "evt_1" } }),
	});

describe("POST /api/v1/inbound-webhooks/[slug]", () => {
	beforeEach(() => {
		vi.mocked(db.processInboundWebhook).mockReset();
	});

	it("passes signature-only webhook requests to the processor", async () => {
		vi.mocked(db.processInboundWebhook).mockResolvedValue({
			status: "dry_run",
			config: { id: "cfg_1", dryRun: true } as never,
			run: {
				id: "run_1",
				signatureValid: true,
				status: "dry_run",
			} as never,
			workflowRun: {
				id: "workflow_run_1",
				status: "dry_run",
				stepCount: 1,
			},
		});

		const response = await POST(
			makeRequest({
				"x-switchbord-signature": "t=1777728000,v1=test",
				"idempotency-key": "evt_1",
			}),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			status: "dry_run",
			runId: "run_1",
			dryRun: true,
			workflowRunId: "workflow_run_1",
			workflowRunStatus: "dry_run",
			workflowStepCount: 1,
		});
		expect(vi.mocked(db.processInboundWebhook)).toHaveBeenCalledWith(
			expect.objectContaining({
				slug: "orders",
				idempotencyKey: "evt_1",
				headers: expect.any(Headers),
			}),
		);
		expect(
			vi.mocked(db.processInboundWebhook).mock.calls[0]?.[0],
		).not.toHaveProperty("secret");
	});

	it("rejects the deprecated raw secret header without forwarding it", async () => {
		const response = await POST(
			makeRequest({
				"x-switchbord-webhook-secret": "whsec_should_not_be_used",
				"x-switchbord-signature": "t=1777728000,v1=test",
			}),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "deprecated_webhook_secret_header",
		});
		expect(vi.mocked(db.processInboundWebhook)).not.toHaveBeenCalled();
	});

	it("rejects query parameter secrets without forwarding the request", async () => {
		const response = await POST(
			makeRequest(
				{ "x-switchbord-signature": "t=1777728000,v1=test" },
				"http://localhost/api/v1/inbound-webhooks/orders?secret=whsec_nope",
			),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "query_secret_not_allowed",
		});
		expect(vi.mocked(db.processInboundWebhook)).not.toHaveBeenCalled();
	});

	it("returns 401 and run id for missing timestamp", async () => {
		vi.mocked(db.processInboundWebhook).mockResolvedValue({
			status: "failed",
			config: { id: "cfg_1", dryRun: true } as never,
			run: {
				id: "run_1",
				signatureValid: false,
				status: "failed",
				errorCode: "missing_timestamp",
			} as never,
		});

		const response = await POST(
			makeRequest({ "x-switchbord-signature": `sha256=${"a".repeat(64)}` }),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "missing_timestamp",
			runId: "run_1",
		});
	});

	it("returns 401 and run id for expired timestamp", async () => {
		vi.mocked(db.processInboundWebhook).mockResolvedValue({
			status: "failed",
			config: { id: "cfg_1", dryRun: true } as never,
			run: {
				id: "run_1",
				signatureValid: false,
				status: "failed",
				errorCode: "expired_timestamp",
			} as never,
		});

		const response = await POST(
			makeRequest({ "x-switchbord-signature": `t=1,v1=${"a".repeat(64)}` }),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "expired_timestamp",
			runId: "run_1",
		});
	});

	it("returns 401 and run id for invalid signature", async () => {
		vi.mocked(db.processInboundWebhook).mockResolvedValue({
			status: "failed",
			config: { id: "cfg_1", dryRun: true } as never,
			run: {
				id: "run_1",
				signatureValid: false,
				status: "failed",
				errorCode: "invalid_signature",
			} as never,
		});

		const response = await POST(
			makeRequest({ "x-switchbord-signature": "t=1777728000,v1=bad" }),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "invalid_signature",
			runId: "run_1",
		});
	});

	it("accepts duplicate signature header formats", async () => {
		vi.mocked(db.processInboundWebhook).mockResolvedValue({
			status: "dry_run",
			config: { id: "cfg_1", dryRun: true } as never,
			run: {
				id: "run_1",
				signatureValid: true,
				status: "dry_run",
			} as never,
		});

		const response = await POST(
			makeRequest({
				"x-switchbord-signature": `t=1777728000,v1=${"0".repeat(64)},v1=${"1".repeat(64)}`,
			}),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(200);
		expect(vi.mocked(db.processInboundWebhook)).toHaveBeenCalledTimes(1);
	});
});
