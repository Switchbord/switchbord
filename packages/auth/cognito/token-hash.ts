/**
 * The `token_hash` of our Cognito email links (BORD-1112, ADR §3.6).
 *
 * The custom-message trigger (apps/cognito-triggers, PR C) renders
 * `{{ .TokenHash }}` as `base64url(cognito username) + "." + {####}` and
 * Cognito substitutes the confirmation code. The username is a generated UUID
 * in this pool, never the email. Parsing is strict: canonical base64url,
 * valid UTF-8, at most 128 printable characters, a 6-8 digit code.
 */
export interface CognitoTokenHash {
	/** Cognito username (not the email). */
	readonly username: string;
	/** The numeric confirmation code from the email. */
	readonly code: string;
}

const MAX_TOKEN_HASH_LENGTH = 256;
const MAX_USERNAME_LENGTH = 128;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const CODE = /^[0-9]{6,8}$/;
/** Printable ASCII without space; Cognito usernames here are UUIDs. */
const USERNAME = /^[!-~]+$/;

const toBase64Url = (text: string): string => {
	let binary = "";
	for (const byte of new TextEncoder().encode(text)) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

const fromBase64Url = (value: string): string => {
	const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
	const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
	return new TextDecoder("utf-8", { fatal: true }).decode(
		Uint8Array.from(binary, (char) => char.charCodeAt(0)),
	);
};

/** The inverse of PR C's encoder (tests and fixtures). */
export const encodeCognitoTokenHash = (
	username: string,
	code: string,
): string => `${toBase64Url(username)}.${code}`;

export const parseCognitoTokenHash = (
	value: string | null | undefined,
): CognitoTokenHash | null => {
	if (typeof value !== "string" || value.length > MAX_TOKEN_HASH_LENGTH) {
		return null;
	}
	const parts = value.split(".");
	if (parts.length !== 2) {
		return null;
	}
	const [encodedUsername, code] = parts;
	if (!BASE64URL.test(encodedUsername) || !CODE.test(code)) {
		return null;
	}
	let username: string;
	try {
		username = fromBase64Url(encodedUsername);
	} catch {
		return null;
	}
	if (
		username.length > MAX_USERNAME_LENGTH ||
		!USERNAME.test(username) ||
		// Canonical only: one encoding per username (no trailing bits).
		toBase64Url(username) !== encodedUsername
	) {
		return null;
	}
	return { username, code };
};
