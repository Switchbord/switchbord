// BORD-1093 (MSG-15) acceptance: "1,000 signed webhook POSTs per minute from
// one IP get 0 × 429", without trusting a tenant-writable secret (review B1).
// Arcjet is replaced by fake per-IP fixed windows with the same shape as
// packages/security secureWebhook: "default" 100 / 60 s, "tenant_signed"
// 6,000 / 60 s.
import { createHmac } from "node:crypto";
import {
	recordWebhookEvent,
	resolveWorkspaceByPhoneNumberId,
	resolveWorkspaceSecret,
} from "@repo/database";
import { secureWebhook } from "@repo/security";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as metaPost } from "../app/webhooks/meta/route";
import { POST as whatsappPost } from "../app/webhooks/whatsapp/route";

/** Platform-owned Meta app secret (env `WEBHOOK_SIGNATURE_SECRET`). */
const PLATFORM_SECRET = "platform-meta-app-secret";
/** A secret a workspace admin pasted into Vault themselves. */
const TENANT_SECRET = "tenant-chosen-secret";
const IP = "203.0.113.7";

const WINDOW_MAX = { default: 100, tenant_signed: 6_000 } as const;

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

const sign = (raw: string, secret = PLATFORM_SECRET) =>
	`sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;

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

/** Fake Arcjet: one fixed window per (profile, source IP). */
const installFakeArcjet = () => {
	const hits = new Map<string, number>();
	const profiles: string[] = [];
	vi.mocked(secureWebhook).mockImplementation(
		async (sourceRequest, options) => {
			const profile = options?.profile ?? "default";
			profiles.push(profile);
			const ip = sourceRequest.headers.get("x-forwarded-for") ?? "unknown";
			const key = `${profile}:${ip}`;
			const count = (hits.get(key) ?? 0) + 1;
			hits.set(key, count);
			if (count > WINDOW_MAX[profile]) {
				throw new Error("Webhook rate limit exceeded");
			}
		},
	);
	return { hits, profiles };
};

const statusesOf = async (responses: Promise<Response>[]) =>
	(await Promise.all(responses)).map((response) => response.status);

const count429 = (statuses: number[]) =>
	statuses.filter((status) => status === 429).length;

const storedSignatureFlags = () =>
	vi
		.mocked(recordWebhookEvent)
		.mock.calls.map(([input]) => input.signatureValid);

describe("Meta webhook Arcjet exemption for signed deliveries", () => {
	const defaultSecretImpl = vi
		.mocked(resolveWorkspaceSecret)
		.getMockImplementation();
	let arcjet: ReturnType<typeof installFakeArcjet>;

	beforeEach(() => {
		process.env.WEBHOOK_SIGNATURE_SECRET = PLATFORM_SECRET;
		vi.mocked(secureWebhook).mockReset();
		vi.mocked(recordWebhookEvent).mockClear();
		vi.mocked(resolveWorkspaceSecret).mockClear();
		vi.mocked(resolveWorkspaceByPhoneNumberId).mockClear();
		arcjet = installFakeArcjet();
	});
	afterEach(() => {
		delete process.env.WEBHOOK_SIGNATURE_SECRET;
		delete process.env.META_WEBHOOK_ARCJET_EXEMPT_SIGNED;
		vi.mocked(secureWebhook).mockReset();
		vi.mocked(secureWebhook).mockResolvedValue(undefined);
		if (defaultSecretImpl) {
			vi.mocked(resolveWorkspaceSecret).mockImplementation(defaultSecretImpl);
		}
	});

	it("flag off (current behaviour): signed traffic from one IP is 429'd after 100", async () => {
		const statuses = [];
		for (let index = 0; index < 150; index += 1) {
			const raw = body(index);
			statuses.push((await metaPost(request(raw, sign(raw)))).status);
		}
		expect(count429(statuses)).toBe(50);
		expect(new Set(arcjet.profiles)).toEqual(new Set(["default"]));
	});

	describe("META_WEBHOOK_ARCJET_EXEMPT_SIGNED=true", () => {
		beforeEach(() => {
			process.env.META_WEBHOOK_ARCJET_EXEMPT_SIGNED = "true";
		});

		it("1,000 POSTs signed with the platform Meta app secret get 0 × 429", async () => {
			const responses: Promise<Response>[] = [];
			for (let index = 0; index < 1_000; index += 1) {
				const raw = body(index);
				const post = index % 2 === 0 ? metaPost : whatsappPost;
				responses.push(post(request(raw, sign(raw))));
			}
			const statuses = await statusesOf(responses);
			expect(count429(statuses)).toBe(0);
			expect(statuses.every((status) => status === 200)).toBe(true);
			expect(secureWebhook).not.toHaveBeenCalled();
			// HMAC verification still runs in ingest: all stored as valid.
			expect(storedSignatureFlags()).toHaveLength(1_000);
			expect(storedSignatureFlags().every(Boolean)).toBe(true);
		});

		it("a tenant self-signed flood is still rate limited (bounded tenant window)", async () => {
			// A workspace admin set their own "Meta App Secret" and signs POSTs.
			vi.mocked(resolveWorkspaceSecret).mockImplementation(async (kind) =>
				kind === "webhook-signing-secret" ? TENANT_SECRET : undefined,
			);
			const responses: Promise<Response>[] = [];
			for (let index = 0; index < 1_000; index += 1) {
				const raw = body(index);
				responses.push(metaPost(request(raw, sign(raw, TENANT_SECRET))));
			}
			// Tenant-configured Meta apps still meet MSG-15 (1,000/min → 0 × 429)…
			expect(count429(await statusesOf(responses))).toBe(0);
			expect(arcjet.profiles).toHaveLength(1_000);
			expect(new Set(arcjet.profiles)).toEqual(new Set(["tenant_signed"]));
			expect(storedSignatureFlags().every(Boolean)).toBe(true);

			// …but never get an unlimited exemption: push past the bound.
			arcjet.hits.set(`tenant_signed:${IP}`, WINDOW_MAX.tenant_signed - 10);
			vi.mocked(recordWebhookEvent).mockClear();
			vi.mocked(resolveWorkspaceByPhoneNumberId).mockClear();
			const statuses = [];
			for (let index = 0; index < 30; index += 1) {
				const raw = body(5_000 + index);
				statuses.push(
					(await metaPost(request(raw, sign(raw, TENANT_SECRET)))).status,
				);
			}
			expect(count429(statuses)).toBe(20);
			// Denied before any DB/Vault lookup, and never stored.
			expect(resolveWorkspaceByPhoneNumberId).toHaveBeenCalledTimes(10);
			expect(recordWebhookEvent).toHaveBeenCalledTimes(10);
		});

		it("without a platform secret in env, nothing is exempt", async () => {
			delete process.env.WEBHOOK_SIGNATURE_SECRET;
			vi.mocked(resolveWorkspaceSecret).mockImplementation(async (kind) =>
				kind === "webhook-signing-secret" ? TENANT_SECRET : undefined,
			);
			for (let index = 0; index < 5; index += 1) {
				const raw = body(index);
				await metaPost(request(raw, sign(raw, TENANT_SECRET)));
			}
			expect(arcjet.profiles).toEqual(Array(5).fill("tenant_signed"));
		});

		it("a well-formed forged signature also hits the default window before storage", async () => {
			const statuses = [];
			for (let index = 0; index < 120; index += 1) {
				const forged = `sha256=${"0".repeat(64)}`;
				statuses.push((await metaPost(request(body(index), forged))).status);
			}
			expect(count429(statuses)).toBe(20);
			expect(arcjet.profiles.filter((p) => p === "tenant_signed")).toHaveLength(
				120,
			);
			expect(arcjet.profiles.filter((p) => p === "default")).toHaveLength(120);
			// Denied requests are not stored; the allowed ones are stored as invalid.
			expect(storedSignatureFlags()).toEqual(Array(100).fill(false));
		});

		it("a malformed signature reaches the default window before any lookup", async () => {
			const statuses = [];
			for (let index = 0; index < 120; index += 1) {
				const raw = body(index);
				statuses.push((await metaPost(request(raw, "sha256=forged"))).status);
			}
			expect(count429(statuses)).toBe(20);
			expect(new Set(arcjet.profiles)).toEqual(new Set(["default"]));
			expect(resolveWorkspaceByPhoneNumberId).toHaveBeenCalledTimes(100);
			expect(storedSignatureFlags()).toEqual(Array(100).fill(false));
		});

		it("unsigned requests are rate limited as before", async () => {
			const statuses = [];
			for (let index = 0; index < 110; index += 1) {
				statuses.push((await metaPost(request(body(index), null))).status);
			}
			expect(count429(statuses)).toBe(10);
			expect(new Set(arcjet.profiles)).toEqual(new Set(["default"]));
		});
	});
});
