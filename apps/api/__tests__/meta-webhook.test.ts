import { createHmac } from "node:crypto";
import { afterEach, expect, test } from "vitest";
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
		new Request("http://localhost/webhooks/meta", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-hub-signature-256": "sha256=invalid",
			},
			body: rawBody,
		}),
	);

	expect(response.status).toBe(401);
	expect(await response.json()).toMatchObject({
		accepted: false,
		reason: "invalid_signature",
	});
});

test("accepts valid webhook payloads and reports ingestion counts", async () => {
	process.env.WEBHOOK_SIGNATURE_SECRET = "super-secret";
	const signature = `sha256=${createHmac("sha256", process.env.WEBHOOK_SIGNATURE_SECRET).update(rawBody).digest("hex")}`;

	const response = await POST(
		new Request("http://localhost/webhooks/meta", {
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
});
