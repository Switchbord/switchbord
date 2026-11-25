import { describe, expect, it } from "vitest";
import {
	IDENTITY_MAX_SKEW_SECONDS,
	IDENTITY_SIGNATURE_HEADER,
	IDENTITY_TIMESTAMP_HEADER,
	signIdentityBody,
	verifyIdentitySignature,
} from "./signature";

// Shared contract with PR C (apps/cognito-triggers): impl/adr/auth-tasks.md "Common rules".
const GOLDEN = {
	secret: "fake-identity-hmac-secret-0123456789abcdef",
	timestamp: "1700000000",
	rawBody: '{"op":"lookup","email":"operator@example.test"}',
	signature:
		"v1=5bf8317c4ba4d94d7323af3a76c9d0dae889f0a14c713888d763d3ad20c4afcb",
} as const;

const verify = (
	overrides: Partial<{
		secret: string;
		timestamp: string | null;
		signature: string | null;
		rawBody: string;
		nowSeconds: number;
	}> = {},
) =>
	verifyIdentitySignature({
		secret: GOLDEN.secret,
		timestamp: GOLDEN.timestamp,
		signature: GOLDEN.signature,
		rawBody: GOLDEN.rawBody,
		nowSeconds: 1_700_000_000,
		...overrides,
	});

describe("identity HMAC (ADR §3.7)", () => {
	it("uses the contract header names and a ±300 s window", () => {
		expect(IDENTITY_TIMESTAMP_HEADER).toBe("x-sb-identity-timestamp");
		expect(IDENTITY_SIGNATURE_HEADER).toBe("x-sb-identity-signature");
		expect(IDENTITY_MAX_SKEW_SECONDS).toBe(300);
	});

	it("signs the golden vector exactly (shared with the trigger client)", () => {
		expect(
			signIdentityBody(GOLDEN.secret, GOLDEN.timestamp, GOLDEN.rawBody),
		).toBe(GOLDEN.signature);
	});

	it("accepts the golden vector", () => {
		expect(verify()).toEqual({ ok: true });
	});

	it("accepts upper-case hex (bytes are compared, not strings)", () => {
		expect(
			verify({ signature: `v1=${GOLDEN.signature.slice(3).toUpperCase()}` }),
		).toEqual({ ok: true });
	});

	it("rejects a signature over a different body, timestamp or secret", () => {
		expect(verify({ rawBody: `${GOLDEN.rawBody} ` })).toEqual({
			ok: false,
			reason: "bad_signature",
		});
		expect(
			verify({ timestamp: "1700000001", nowSeconds: 1_700_000_001 }),
		).toEqual({ ok: false, reason: "bad_signature" });
		expect(
			verify({ secret: "another-fake-identity-secret-0123456789ab" }),
		).toEqual({ ok: false, reason: "bad_signature" });
	});

	it("rejects missing and malformed headers", () => {
		for (const signature of [
			null,
			"",
			GOLDEN.signature.slice(3),
			`v2=${GOLDEN.signature.slice(3)}`,
			`${GOLDEN.signature}00`,
			GOLDEN.signature.slice(0, -2),
			`v1=${"z".repeat(64)}`,
			`${GOLDEN.signature},v1=${"0".repeat(64)}`,
		]) {
			expect(verify({ signature }), String(signature)).toEqual({
				ok: false,
				reason: "malformed",
			});
		}
		for (const timestamp of [
			null,
			"",
			"17e8",
			"-1700000000",
			"1700000000.5",
			" 1700000000",
			"0x6553f100",
		]) {
			expect(verify({ timestamp }), String(timestamp)).toEqual({
				ok: false,
				reason: "malformed",
			});
		}
	});

	it("rejects timestamps outside ±300 s and accepts the window edges", () => {
		expect(verify({ nowSeconds: 1_700_000_000 + 300 })).toEqual({ ok: true });
		expect(verify({ nowSeconds: 1_700_000_000 - 300 })).toEqual({ ok: true });
		expect(verify({ nowSeconds: 1_700_000_000 + 301 })).toEqual({
			ok: false,
			reason: "skew",
		});
		expect(verify({ nowSeconds: 1_700_000_000 - 301 })).toEqual({
			ok: false,
			reason: "skew",
		});
	});
});
