import { createHmac } from "node:crypto";

/**
 * Identity endpoint request signing (ADR impl/adr/auth.md §3.7). PR D verifies
 * the same format; both test the shared golden vector.
 */
export const IDENTITY_TIMESTAMP_HEADER = "x-sb-identity-timestamp";
export const IDENTITY_SIGNATURE_HEADER = "x-sb-identity-signature";

/** `v1=` + lowercase hex HMAC-SHA256(secret, "<unix seconds>.<raw body>"). */
export const signIdentityRequest = (
	secret: string,
	timestamp: number,
	rawBody: string,
): string =>
	`v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex")}`;
