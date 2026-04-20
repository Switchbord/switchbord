import { createHmac } from "node:crypto";
import { expect, test } from "vitest";
import { GET as getOperations } from "../app/internal/operations/route";
import { POST as replayWebhook } from "../app/internal/webhook-events/[webhookEventId]/replay/route";
import { POST as receiveWebhook } from "../app/webhooks/whatsapp/route";

test("operations route returns snapshot and recent operational data", async () => {
	const response = await getOperations();
	const payload = (await response.json()) as {
		snapshot: {
			webhookQueueDepth: number;
			noTrafficDiagnostics: {
				lookbackWindowHours: number;
				webhooksReceivedInLookbackWindow: number;
				validSignaturesInLookbackWindow: number;
				invalidSignaturesInLookbackWindow: number;
			};
		};
		accountAlerts: Array<{
			severity: string;
			status: string;
			type: string;
			description: string;
			createdAt: string;
		}>;
		webhookDeliveries: unknown[];
		outboxJobs: unknown[];
		auditLogEntries: unknown[];
	};

	expect(response.status).toBe(200);
	expect(payload.snapshot.webhookQueueDepth).toBeGreaterThanOrEqual(0);
	expect(payload.snapshot.noTrafficDiagnostics.lookbackWindowHours).toBe(24);
	expect(
		payload.snapshot.noTrafficDiagnostics.webhooksReceivedInLookbackWindow,
	).toBeGreaterThanOrEqual(0);
	expect(
		payload.snapshot.noTrafficDiagnostics.validSignaturesInLookbackWindow,
	).toBeGreaterThanOrEqual(0);
	expect(
		payload.snapshot.noTrafficDiagnostics.invalidSignaturesInLookbackWindow,
	).toBeGreaterThanOrEqual(0);
	expect(payload.accountAlerts.length).toBeGreaterThan(0);
	expect(payload.accountAlerts[0]).toEqual(
		expect.objectContaining({
			createdAt: expect.any(String),
			description: expect.any(String),
			severity: expect.any(String),
			status: expect.any(String),
			type: expect.any(String),
		}),
	);
	expect(payload.webhookDeliveries.length).toBeGreaterThan(0);
	expect(payload.outboxJobs.length).toBeGreaterThan(0);
	expect(payload.auditLogEntries.length).toBeGreaterThan(0);
});

test("replay route queues a webhook replay job", async () => {
	const response = await replayWebhook(new Request("http://localhost"), {
		params: Promise.resolve({
			webhookEventId: "wh-failed-1",
		}),
	});
	const payload = (await response.json()) as {
		accepted: boolean;
		delivery: {
			processingStatus: string;
			attemptCount: number;
		};
		job: {
			jobType: string;
			status: string;
		};
	};

	expect(response.status).toBe(202);
	expect(payload.accepted).toBe(true);
	expect(payload.delivery.processingStatus).toBe("queued");
	expect(payload.delivery.attemptCount).toBeGreaterThan(1);
	expect(payload.job.jobType).toBe("webhook.replay");
	expect(payload.job.status).toBe("pending");
});

test("whatsapp webhook route records accepted webhook metadata", async () => {
	process.env.WEBHOOK_SIGNATURE_SECRET = "test-secret";
	const body = JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: "test-delivery-1",
				changes: [{ field: "messages" }],
			},
		],
	});
	const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(body).digest("hex")}`;
	const response = await receiveWebhook(
		new Request("http://localhost/webhooks/whatsapp?w=ws-test", {
			body,
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": signature,
			},
			method: "POST",
		}),
	);
	const payload = (await response.json()) as {
		accepted: boolean;
		signatureValid: boolean;
		summary: {
			messageCount: number;
			statusCount: number;
		};
		webhookEventId: string;
		outboxJobId: string;
		requestId: string;
	};

	expect(response.status).toBe(200);
	expect(payload.accepted).toBe(true);
	expect(payload.signatureValid).toBe(true);
	expect(payload.summary.messageCount).toBeGreaterThanOrEqual(0);
	expect(payload.summary.statusCount).toBe(0);
	expect(payload.webhookEventId).toBeTruthy();
	expect(payload.outboxJobId).toBeTruthy();
	expect(payload.requestId).toBeTruthy();
	delete process.env.WEBHOOK_SIGNATURE_SECRET;
});
