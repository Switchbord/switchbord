/**
 * The Cognito session resolver behind both entry points (BORD-1112, ADR §3.3):
 * `auth()` (Server Components, route handlers, actions) and `updateSession()`
 * (the proxy). It never writes cookies itself; it returns the writes so each
 * caller can apply them where its context allows.
 *
 * 1. No session cookies: signed out, nothing else runs.
 * 2. A valid access token with more than REFRESH_LEEWAY_SECONDS left: done.
 * 3. Otherwise, with a refresh cookie: GetTokensFromRefreshToken.
 *    - refreshed: verify the new token, write the cookie(s);
 *    - revoked (or the new token is rejected): clear the cookies, signed out;
 *    - timeout/unreachable: signed out for this request, cookies kept,
 *      `degradedReason` set (a still-valid expiring token stays signed in).
 * Fails closed: anything unverifiable is signed out.
 */
import { type CognitoConfig, getCognitoConfig } from "./config";
import {
	type CookieSource,
	type CookieWrite,
	clearCognitoCookies,
	createCookieRecorder,
	readCognitoCookies,
	writeCognitoSessionCookies,
} from "./cookies";
import { refreshCognitoTokens } from "./tokens";
import {
	type CognitoIdentity,
	CognitoTokenError,
	verifyCognitoAccessToken,
} from "./verify";

type Env = Readonly<Record<string, string | undefined>>;

/** Refresh when the access token expires within this window. */
export const REFRESH_LEEWAY_SECONDS = 60;

export type CognitoSessionOutcome =
	| "none"
	| "valid"
	| "refreshed"
	| "invalid"
	| "revoked"
	| "unavailable";

export interface CognitoSessionResult {
	readonly identity: CognitoIdentity | null;
	/** The verified access token behind `identity` (server-side use only). */
	readonly accessToken: string | null;
	/** Cookies to set (refreshed tokens) or expire (Max-Age 0). */
	readonly cookieWrites: readonly CookieWrite[];
	/** Set only when the request is signed out because Cognito was unavailable. */
	readonly degradedReason: "timeout" | "error" | null;
	readonly outcome: CognitoSessionOutcome;
}

export interface ResolveCognitoSessionInput {
	readonly cookies: CookieSource;
	readonly config?: CognitoConfig;
	readonly env?: Env;
}

type Verification =
	| { readonly identity: CognitoIdentity }
	| { readonly failure: CognitoTokenError["reason"] };

const verify = async (
	token: string,
	config: CognitoConfig,
): Promise<Verification> => {
	try {
		return { identity: await verifyCognitoAccessToken(token, config) };
	} catch (error) {
		return {
			failure: error instanceof CognitoTokenError ? error.reason : "invalid",
		};
	}
};

const signedOut = (
	outcome: CognitoSessionOutcome,
	cookieWrites: readonly CookieWrite[] = [],
	degradedReason: CognitoSessionResult["degradedReason"] = null,
): CognitoSessionResult => ({
	identity: null,
	accessToken: null,
	cookieWrites,
	degradedReason,
	outcome,
});

const signedIn = (
	identity: CognitoIdentity,
	accessToken: string,
	outcome: "valid" | "refreshed",
	cookieWrites: readonly CookieWrite[] = [],
): CognitoSessionResult => ({
	identity,
	accessToken,
	cookieWrites,
	degradedReason: null,
	outcome,
});

const clearingWrites = (env: Env): readonly CookieWrite[] => {
	const recorder = createCookieRecorder();
	clearCognitoCookies(recorder, env);
	return recorder.writes;
};

export const resolveCognitoSession = async (
	input: ResolveCognitoSessionInput,
): Promise<CognitoSessionResult> => {
	const env = input.env ?? process.env;
	const { accessToken, refreshToken } = readCognitoCookies(input.cookies, env);
	if (!accessToken && !refreshToken) {
		return signedOut("none");
	}

	const config = input.config ?? getCognitoConfig(env);
	let current: CognitoIdentity | null = null;

	if (accessToken) {
		const verification = await verify(accessToken, config);
		if ("identity" in verification) {
			current = verification.identity;
			const secondsLeft = current.expiresAt - Math.floor(Date.now() / 1000);
			if (secondsLeft > REFRESH_LEEWAY_SECONDS) {
				return signedIn(current, accessToken, "valid");
			}
		} else if (verification.failure === "unavailable") {
			// Signing keys unreachable: nothing can be verified, a refresh would
			// not help, and the cookies may well be fine.
			return signedOut("unavailable", [], "error");
		}
	}

	if (!refreshToken) {
		return current && accessToken
			? signedIn(current, accessToken, "valid")
			: signedOut("invalid", clearingWrites(env));
	}

	const refreshed = await refreshCognitoTokens(refreshToken, config);
	if (refreshed.kind === "revoked") {
		return signedOut("revoked", clearingWrites(env));
	}
	if (refreshed.kind === "unavailable") {
		// One line, no token or cookie values.
		console.warn(
			`[auth/cognito] token refresh unavailable (${refreshed.reason}); ${
				current ? "keeping the current token" : "treating request as signed out"
			}`,
		);
		return current && accessToken
			? signedIn(current, accessToken, "valid")
			: signedOut("unavailable", [], refreshed.reason);
	}

	const verification = await verify(refreshed.accessToken, config);
	if (!("identity" in verification)) {
		return verification.failure === "unavailable"
			? signedOut("unavailable", [], "error")
			: signedOut("invalid", clearingWrites(env));
	}

	const recorder = createCookieRecorder();
	writeCognitoSessionCookies(
		recorder,
		{
			accessToken: refreshed.accessToken,
			refreshToken: refreshed.refreshToken,
		},
		env,
	);
	return signedIn(
		verification.identity,
		refreshed.accessToken,
		"refreshed",
		recorder.writes,
	);
};
