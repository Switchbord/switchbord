import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/v1/inbound-webhooks/[slug]/route";

const db = await import("@repo/database");

const makeRequest = (headers: Record<string, string> = {}) =>
	new Request("http://localhost/api/v1/inbound-webhooks/orders", {
		method: "POST",
		headers,
		body: JSON.stringify({ event: { id: "evt_1" } }),
	});

describe("POST /api/v1/inbound-webhooks/[slug]", () => {
	beforeEach(() => {
		vi.mocked(db.processInboundWebhook).mockReset();
	});

	it("returns 401 when no one-time webhook secret is supplied", async () => {
		const response = await POST(makeRequest(), {
			params: Promise.resolve({ slug: "orders" }),
		});

		expect(response.status).toBe(401);
		expect(vi.mocked(db.processInboundWebhook)).not.toHaveBeenCalled();
	});

	it("returns 401 and run id for invalid signature", async () => {
		vi.mocked(db.processInboundWebhook).mockResolvedValue({
			status: "failed",
			config: { id: "cfg_1", dryRun: true } as never,
			run: {
				id: "run_1",
				signatureValid: false,
				status: "failed",
			} as never,
		});

		const response = await POST(
			makeRequest({ "x-switchbord-webhook-secret": "whsec_test" }),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			error: "invalid_signature",
			runId: "run_1",
		});
	});

	it("accepts valid dry-run webhooks", async () => {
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
				"x-switchbord-webhook-secret": "whsec_test",
				"x-switchbord-signature": "sha256=test",
				"idempotency-key": "evt_1",
			}),
			{ params: Promise.resolve({ slug: "orders" }) },
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			status: "dry_run",
			runId: "run_1",
			dryRun: true,
		});
		expect(vi.mocked(db.processInboundWebhook)).toHaveBeenCalledWith(
			expect.objectContaining({
				slug: "orders",
				secret: "whsec_test",
				idempotencyKey: "evt_1",
			}),
		);
	});
});
