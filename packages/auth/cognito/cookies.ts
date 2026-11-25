/**
 * Cognito session cookies (BORD-1112, ADR §3.3).
 *
 * All cookies are `HttpOnly; SameSite=Lax; Path=/`. In production they are
 * also `Secure` and use the `__Host-` prefix, which browsers only accept from
 * the exact host over https with no `Domain`: a sibling subdomain cannot plant
 * or overwrite them (session fixation). Outside production (http dev) the
 * prefix and `Secure` are dropped. Tokens never go into a URL, JS-readable
 * storage or a response body.
 *
 * Sources and targets are the minimal `{ get(name) }` / `{ set(name, value,
 * options) }` shapes, so Next's `cookies()`, `request.cookies` and
 * `response.cookies` all fit.
 */
type Env = Readonly<Record<string, string | undefined>>;

export type CognitoCookieKind = "auth" | "refresh" | "recovery";

export interface CognitoCookieOptions {
	readonly httpOnly: true;
	readonly secure: boolean;
	readonly sameSite: "lax";
	readonly path: "/";
	readonly maxAge: number;
}

export interface CookieSource {
	get(name: string): { readonly value: string } | undefined;
}

export interface CookieTarget {
	set(name: string, value: string, options: CognitoCookieOptions): unknown;
}

export interface CookieWrite {
	readonly name: string;
	readonly value: string;
	readonly options: CognitoCookieOptions;
}

const BASE_NAMES: Readonly<Record<CognitoCookieKind, string>> = {
	auth: "sb-auth",
	refresh: "sb-refresh",
	recovery: "sb-recovery",
};

const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60;

const MAX_AGE_SECONDS: Readonly<Record<CognitoCookieKind, number>> = {
	auth: THIRTY_DAYS_SECONDS,
	refresh: THIRTY_DAYS_SECONDS,
	recovery: 15 * 60,
};

/** Browsers cap a cookie at ~4096 bytes including its name and attributes. */
const MAX_TOKEN_COOKIE_LENGTH = 4096;
const MAX_RECOVERY_COOKIE_LENGTH = 512;
/** JWS compact form (header.payload.signature), base64url. */
const ACCESS_TOKEN_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]+$/;
/** Opaque to us (Cognito refresh tokens are JWE); cookie-safe characters only. */
const REFRESH_TOKEN_SHAPE = /^[\w.-]+$/;
const BASE64URL_SHAPE = /^[\w-]+$/;
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Cognito confirmation codes are numeric (6 digits today). */
const RECOVERY_CODE_PATTERN = /^\d{6,8}$/;

const isProduction = (env: Env): boolean => env.NODE_ENV === "production";

export const cognitoCookieName = (
	kind: CognitoCookieKind,
	env: Env = process.env,
): string =>
	isProduction(env) ? `__Host-${BASE_NAMES[kind]}` : BASE_NAMES[kind];

export const cognitoCookieOptions = (
	kind: CognitoCookieKind,
	env: Env = process.env,
): CognitoCookieOptions => ({
	httpOnly: true,
	secure: isProduction(env),
	sameSite: "lax",
	path: "/",
	maxAge: MAX_AGE_SECONDS[kind],
});

const readValue = (
	source: CookieSource,
	name: string,
	maxLength: number,
): string | null => {
	const value = source.get(name)?.value;
	return typeof value === "string" &&
		value.length > 0 &&
		value.length <= maxLength
		? value
		: null;
};

const clear = (target: CookieTarget, kind: CognitoCookieKind, env: Env) => {
	target.set(cognitoCookieName(kind, env), "", {
		...cognitoCookieOptions(kind, env),
		maxAge: 0,
	});
};

export interface CognitoCookieTokens {
	readonly accessToken: string | null;
	readonly refreshToken: string | null;
}

/** Reads the session cookies; malformed or oversized values count as absent. */
export const readCognitoCookies = (
	source: CookieSource,
	env: Env = process.env,
): CognitoCookieTokens => {
	const accessToken = readValue(
		source,
		cognitoCookieName("auth", env),
		MAX_TOKEN_COOKIE_LENGTH,
	);
	const refreshToken = readValue(
		source,
		cognitoCookieName("refresh", env),
		MAX_TOKEN_COOKIE_LENGTH,
	);
	return {
		accessToken:
			accessToken && ACCESS_TOKEN_SHAPE.test(accessToken) ? accessToken : null,
		refreshToken:
			refreshToken && REFRESH_TOKEN_SHAPE.test(refreshToken)
				? refreshToken
				: null,
	};
};

/**
 * Writes the access token and, when given (sign-in or rotation), the refresh
 * token. The ID token is never stored.
 */
export const writeCognitoSessionCookies = (
	target: CookieTarget,
	tokens: {
		readonly accessToken: string;
		readonly refreshToken?: string | null;
	},
	env: Env = process.env,
): void => {
	target.set(
		cognitoCookieName("auth", env),
		tokens.accessToken,
		cognitoCookieOptions("auth", env),
	);
	if (tokens.refreshToken) {
		target.set(
			cognitoCookieName("refresh", env),
			tokens.refreshToken,
			cognitoCookieOptions("refresh", env),
		);
	}
};

/**
 * Expires the access and refresh cookies. The recovery cookie is separate (a
 * password-reset link must survive a stale session); sign-out clears it with
 * `clearRecoveryCookie`.
 */
export const clearCognitoCookies = (
	target: CookieTarget,
	env: Env = process.env,
): void => {
	clear(target, "auth", env);
	clear(target, "refresh", env);
};

/** Collects writes so a caller can replay them onto several targets. */
export const createCookieRecorder = (): CookieTarget & {
	readonly writes: CookieWrite[];
} => {
	const writes: CookieWrite[] = [];
	return {
		writes,
		set: (name, value, options) => {
			writes.push({ name, value, options });
		},
	};
};

export interface RecoveryCookieValue {
	/** Cognito username (a generated UUID, not the email). */
	readonly username: string;
	/** The confirmation code from the reset email. */
	readonly code: string;
}

const isRecoveryValue = (username: unknown, code: unknown): boolean =>
	typeof username === "string" &&
	UUID_PATTERN.test(username) &&
	typeof code === "string" &&
	RECOVERY_CODE_PATTERN.test(code);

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

/** Stores `{u, c}` as base64url JSON for the update-password step (15 min). */
export const writeRecoveryCookie = (
	target: CookieTarget,
	value: RecoveryCookieValue,
	env: Env = process.env,
): void => {
	if (!isRecoveryValue(value.username, value.code)) {
		throw new TypeError("Refusing to store a malformed recovery value");
	}
	target.set(
		cognitoCookieName("recovery", env),
		toBase64Url(JSON.stringify({ u: value.username, c: value.code })),
		cognitoCookieOptions("recovery", env),
	);
};

/** Returns the stored recovery value, or null when absent or malformed. */
export const readRecoveryCookie = (
	source: CookieSource,
	env: Env = process.env,
): RecoveryCookieValue | null => {
	const raw = readValue(
		source,
		cognitoCookieName("recovery", env),
		MAX_RECOVERY_COOKIE_LENGTH,
	);
	if (!raw || !BASE64URL_SHAPE.test(raw)) {
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(fromBase64Url(raw));
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			return null;
		}
		const { u, c, ...rest } = parsed as Record<string, unknown>;
		if (Object.keys(rest).length > 0 || !isRecoveryValue(u, c)) {
			return null;
		}
		return { username: u as string, code: c as string };
	} catch {
		return null;
	}
};

export const clearRecoveryCookie = (
	target: CookieTarget,
	env: Env = process.env,
): void => {
	clear(target, "recovery", env);
};
