import { describe, expect, it, vi } from "vitest";
import {
	INBOUND_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
	mapInboundWebhookConfigRow,
	mapInboundWebhookPayload,
	signInboundWebhookPayload,
	verifyInboundWebhookSecretHash,
	verifyInboundWebhookSignature,
} from "./inbound-webhooks";

describe("inbound webhook adapter", () => {
	it("signs and verifies timestamped payloads with HMAC SHA-256", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const signature = signInboundWebhookPayload(secret, rawBody, timestamp);

		expect(signature).toMatch(/^t=1777728000,v1=[a-f0-9]{64}$/);
		expect(
			verifyInboundWebhookSignature(secret, rawBody, signature, {
				now: timestamp * 1000,
			}),
		).toEqual({ valid: true });
		expect(
			verifyInboundWebhookSignature(secret, `${rawBody}x`, signature, {
				now: timestamp * 1000,
			}),
		).toEqual({ valid: false, reason: "invalid_signature" });
		expect(
			verifyInboundWebhookSignature("wrong", rawBody, signature, {
				now: timestamp * 1000,
			}),
		).toEqual({ valid: false, reason: "invalid_signature" });
	});

	it("rejects missing timestamps", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const legacySignature = `sha256=${"a".repeat(64)}`;

		expect(
			verifyInboundWebhookSignature(secret, rawBody, legacySignature, {
				now: 1_777_728_000_000,
			}),
		).toEqual({ valid: false, reason: "missing_timestamp" });
	});

	it("rejects expired timestamps outside the replay window", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const signature = signInboundWebhookPayload(secret, rawBody, timestamp);

		expect(
			verifyInboundWebhookSignature(secret, rawBody, signature, {
				now:
					(timestamp + INBOUND_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS + 1) * 1000,
			}),
		).toEqual({ valid: false, reason: "expired_timestamp" });
	});

	it("accepts duplicate v1 values and multiple signature headers in compatible formats", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const badDigest = "0".repeat(64);
		const goodSignature = signInboundWebhookPayload(secret, rawBody, timestamp);
		const goodDigest = goodSignature.split("v1=")[1];

		expect(
			verifyInboundWebhookSignature(
				secret,
				rawBody,
				`t=${timestamp},v1=${badDigest},v1=${goodDigest}`,
				{ now: timestamp * 1000 },
			),
		).toEqual({ valid: true });
		expect(
			verifyInboundWebhookSignature(
				secret,
				rawBody,
				`t=${timestamp}, v1=${badDigest}, ${goodSignature}`,
				{ now: timestamp * 1000 },
			),
		).toEqual({ valid: true });
	});

	it("defaults signature verification time to Date.now", () => {
		const secret = "whsec_test_secret";
		const rawBody = JSON.stringify({ event: { id: "evt_1" } });
		const timestamp = 1_777_728_000;
		const signature = signInboundWebhookPayload(secret, rawBody, timestamp);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(timestamp * 1000);

		try {
			expect(verifyInboundWebhookSignature(secret, rawBody, signature)).toEqual(
				{
					valid: true,
				},
			);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("compares stored secret hashes without exposing raw secret", () => {
		const secret = "whsec_test_secret";
		const hash =
			"7a200eb89adb0904fd5bc5ac4cac4f9528b0ac7bf03cbc2aa1508c26b055776f";

		expect(verifyInboundWebhookSecretHash(secret, hash)).toBe(true);
		expect(verifyInboundWebhookSecretHash("wrong", hash)).toBe(false);
	});

	it("maps payload fields by dot path including array indexes", () => {
		const payload = {
			customer: { phone: "+155****4567" },
			event: {
				id: "evt_123",
				template_name: "order_confirmation",
				parameters: [{ text: "A-100" }],
			},
		};

		expect(
			mapInboundWebhookPayload(payload, {
				to: "customer.phone",
				templateName: "event.template_name",
				firstParameter: "event.parameters.0.text",
				missing: "event.nope",
			}),
		).toEqual({
			to: "+155****4567",
			templateName: "order_confirmation",
			firstParameter: "A-100",
		});
	});

	it("rejects unsafe mapping targets before object mutation", () => {
		expect(() =>
			mapInboundWebhookPayload(
				{ customer: { phone: "+155****4567" } },
				{ "__proto__.polluted": "literal:yes" },
			),
		).toThrow("unsafe_mapping_target");
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it("maps builder expressions into nested transactional parameters", () => {
		const payload = {
			customer: { phone: "+155****4567" },
			receipt: {
				id: "R-1001",
				pdf: "https://example.com/R-1001.pdf",
			},
		};

		expect(
			mapInboundWebhookPayload(payload, {
				to: "path:customer.phone",
				templateName: "literal:payment_receipt_document",
				"parameters.body.1": "path:receipt.id",
				"parameters.header.document.link": "path:receipt.pdf",
				"parameters.header.document.filename": "literal:receipt.pdf",
				"parameters.buttons.url.0.index": "json:0",
			}),
		).toEqual({
			to: "+155****4567",
			templateName: "payment_receipt_document",
			parameters: {
				body: { "1": "R-1001" },
				header: {
					document: {
						link: "https://example.com/R-1001.pdf",
						filename: "receipt.pdf",
					},
				},
				buttons: { url: [{ index: 0 }] },
			},
		});
	});

	it("maps config rows without raw secret material", () => {
		const mapped = mapInboundWebhookConfigRow({
			id: "cfg_1",
			workspace_id: "ws_1",
			name: "Orders",
			slug: "orders-abc123",
			secret_hash: "hash_should_not_escape",
			secret_prefix: "whsec_test",
			is_enabled: false,
			action_type: "transactional_template_send",
			channel_id: null,
			template_name: "order_confirmation",
			template_locale: "en_US",
			mapping: { to: "customer.phone" },
			allowed_template_names: ["order_confirmation"],
			dry_run: true,
			created_by: "user_1",
			created_at: "2026-05-02T00:00:00.000Z",
			updated_at: "2026-05-02T00:00:00.000Z",
			last_triggered_at: null,
		});

		expect(mapped.secretPrefix).toBe("whsec_test");
		expect("secret_hash" in mapped).toBe(false);
		expect("secretHash" in mapped).toBe(false);
		expect(mapped.workspaceId).toBe("ws_1");
		expect(mapped.dryRun).toBe(true);
	});
});
