// BORD-1093 (MSG-15) acceptance: "1,000 signed webhook POSTs per minute from
// one IP get 0 × 429". Arcjet is replaced by a fake 100 req/60 s fixed window
// per source IP, the same shape as packages/security secureWebhook.
import { createHmac } from "node:crypto";
import { recordWebhookEvent } from "@repo/database";
import { secureWebhook } from "@repo/security";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as metaPost } from "../app/webhooks/meta/route";
import { POST as whatsappPost } from "../app/webhooks/whatsapp/route";

const SECRET = "test-signing-secret";
const IP = "203.0.113.7";

const body = (index: number) =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: "waba-1",
				changes: [
					{
						field: "messages",
						value: {
							metadata: { phone_number_id: "12345" },
							statuses: [
								{
									id: `wamid.status-${index}`,
									status: "delivered",
									timestamp: "1763287200",
									recipient_id: "15550001111",
								},
							],
						},
					},
				],
			},
		],
	});

const sign = (raw: string) =>
	`sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;

const request = (raw: string, signature: string | null) =>
	new Request("http://localhost/webhooks/meta?w=ws-test", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-forwarded-for": IP,
			...(signature ? { "x-hub-signature-256": signature } : {}),
		},
		body: raw,
	});

/** Fake Arcjet fixedWindow(60 s, max 100) keyed on the source IP. */
const installFakeArcjetWindow = () => {
	const hits = new Map<string, number>();
	vi.mocked(secureWebhook).mockImplementation(async (sourceRequest) => {
		const ip = sourceRequest.headers.get("x-forwarded-for") ?? "unknown";
		const count = (hits.get(ip) ?? 0) + 1;
		hits.set(ip, count);
		if (count > 100) {
			throw new Error("Webhook rate limit exceeded");
		}
	});
};

const statusesOf = async (responses: Promise<Response>[]) =>
	(await Promise.all(responses)).map((response) => response.status);

describe("Meta webhook Arcjet exemption for signed deliveries", () => {
	beforeEach(() => {
		process.env.WEBHOOK_SIGNATURE_SECRET = SECRET;
		vi.mocked(secureWebhook).mockReset();
		vi.mocked(recordWebhookEvent).mockClear();
		installFakeArcjetWindow();
	});
	afterEach(() => {
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
		delete process.env.META_WEBHOOK_ARCJET_EXEMPT_SIGNED;
		vi.mocked(secureWebhook).mockReset();
		vi.mocked(secureWebhook).mockResolvedValue(undefined);
	});

	it("flag off (current behaviour): signed traffic from one IP is 429'd after 100", async () => {
		const statuses = [];
		for (let index = 0; index < 150; index += 1) {
			const raw = body(index);
			statuses.push((await metaPost(request(raw, sign(raw)))).status);
		}
		expect(statuses.filter((status) => status === 429)).toHaveLength(50);
	});

	describe("META_WEBHOOK_ARCJET_EXEMPT_SIGNED=true", () => {
		beforeEach(() => {
			process.env.META_WEBHOOK_ARCJET_EXEMPT_SIGNED = "true";
		});

		it("1,000 signed POSTs from one IP get 0 × 429 and are all accepted", async () => {
			const responses: Promise<Response>[] = [];
			for (let index = 0; index < 1_000; index += 1) {
				const raw = body(index);
				const post = index % 2 === 0 ? metaPost : whatsappPost;
				responses.push(post(request(raw, sign(raw))));
			}
			const statuses = await statusesOf(responses);
			expect(statuses.filter((status) => status === 429)).toHaveLength(0);
			expect(statuses.every((status) => status === 200)).toBe(true);
			expect(secureWebhook).not.toHaveBeenCalled();
			expect(recordWebhookEvent).toHaveBeenCalledTimes(1_000);
		});

		it("keeps HMAC verification: a bad signature still goes through Arcjet before storage", async () => {
			const statuses = [];
			for (let index = 0; index < 120; index += 1) {
				const raw = body(index);
				statuses.push((await metaPost(request(raw, "sha256=forged"))).status);
			}
			expect(statuses.filter((status) => status === 429)).toHaveLength(20);
			expect(secureWebhook).toHaveBeenCalledTimes(120);
			// Denied requests are not stored; the allowed ones are stored as invalid.
			expect(recordWebhookEvent).toHaveBeenCalledTimes(100);
			expect(
				vi
					.mocked(recordWebhookEvent)
					.mock.calls.every(([input]) => input.signatureValid === false),
			).toBe(true);
		});

		it("unsigned requests are rate limited as before", async () => {
			const statuses = [];
			for (let index = 0; index < 110; index += 1) {
				statuses.push((await metaPost(request(body(index), null))).status);
			}
			expect(statuses.filter((status) => status === 429)).toHaveLength(10);
		});
	});
});
