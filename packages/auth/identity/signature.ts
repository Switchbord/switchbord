/**
 * BORD-1112 (ADR §3.7): request signature of the Cognito identity endpoint.
 *
 *   x-sb-identity-timestamp: <unix seconds>
 *   x-sb-identity-signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
 *
 * The trigger client (apps/cognito-triggers) signs with the same function shape; both test
 * the shared golden vector (impl/adr/auth-tasks.md, "Common rules").
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const IDENTITY_TIMESTAMP_HEADER = "x-sb-identity-timestamp";
export const IDENTITY_SIGNATURE_HEADER = "x-sb-identity-signature";
export const IDENTITY_MAX_SKEW_SECONDS = 300;

const TIMESTAMP_RE = /^[0-9]{1,12}$/;
const SIGNATURE_RE = /^v1=([0-9a-fA-F]{64})$/;

export type IdentitySignatureResult =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly reason: "malformed" | "skew" | "bad_signature";
	  };

const mac = (secret: string, timestamp: string, rawBody: string): Buffer =>
	createHmac("sha256", secret)
		.update(`${timestamp}.${rawBody}`, "utf8")
		.digest();

/** `v1=<lowercase hex>` for `"<timestamp>.<rawBody>"`. */
export const signIdentityBody = (
	secret: string,
	timestamp: string,
	rawBody: string,
): string => `v1=${mac(secret, timestamp, rawBody).toString("hex")}`;

export const verifyIdentitySignature = (input: {
	readonly secret: string;
	readonly timestamp: string | null;
	readonly signature: string | null;
	readonly rawBody: string;
	readonly nowSeconds: number;
}): IdentitySignatureResult => {
	const { timestamp, signature } = input;
	if (timestamp === null || !TIMESTAMP_RE.test(timestamp)) {
		return { ok: false, reason: "malformed" };
	}
	const provided = signature === null ? null : SIGNATURE_RE.exec(signature);
	if (provided === null) {
		return { ok: false, reason: "malformed" };
	}
	if (
		Math.abs(input.nowSeconds - Number(timestamp)) > IDENTITY_MAX_SKEW_SECONDS
	) {
		return { ok: false, reason: "skew" };
	}
	const expected = mac(input.secret, timestamp, input.rawBody);
	const actual = Buffer.from(provided[1], "hex");
	// both are 32 bytes (64 hex digits checked above): timingSafeEqual never throws here
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
		return { ok: false, reason: "bad_signature" };
	}
	return { ok: true };
};
