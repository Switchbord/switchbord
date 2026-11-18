/**
 * Local verification of Cognito access tokens (BORD-1112, ADR §3.3, attack
 * checklist §9 item 2).
 *
 * `aws-jwt-verify` checks the RS256 signature against the pool JWKS, `iss`
 * (our pool only), `token_use = access`, `client_id` (our app client only) and
 * `exp`/`nbf`. On top of that the token must carry our pre-token-generation
 * claims: a UUID `uid` (the app identity, C1) and `role = authenticated`.
 * Cognito's own `sub` is never used as the identity. Every failure is a
 * `CognitoTokenError` with a fixed message: no token or claim value leaks.
 */
import { CognitoJwtVerifier } from "aws-jwt-verify";
import {
	FetchError,
	JwksNotAvailableInCacheError,
	JwksValidationError,
	JwtExpiredError,
	WaitPeriodNotYetEndedJwkError,
} from "aws-jwt-verify/error";
import { SimpleFetcher } from "aws-jwt-verify/https";
import { type Jwks, SimpleJwksCache } from "aws-jwt-verify/jwk";
import type { JwtPayload } from "aws-jwt-verify/jwt-model";
import { resolveAuthRequestTimeoutMs } from "../backend";
import { type CognitoConfig, getCognitoConfig } from "./config";

export interface CognitoIdentity {
	/** The app user id (`auth.users.id`), from the `uid` claim. */
	readonly uid: string;
	/** Cognito's own subject. Not the app identity. */
	readonly sub: string;
	/** Cognito username (a generated UUID in this pool). */
	readonly username: string;
	readonly email: string | null;
	/** True only for `sb_email_verified === true`. */
	readonly emailVerified: boolean;
	readonly firstName?: string;
	readonly lastName?: string;
	readonly fullName?: string;
	/** `exp`, epoch seconds. */
	readonly expiresAt: number;
	/** `auth_time`, epoch seconds. */
	readonly authTime: number;
}

/**
 * `expired`: genuine but past `exp` (refreshable). `invalid`: anything else
 * wrong with the token. `unavailable`: the JWKS could not be loaded, so the
 * token could not be checked at all (infrastructure, not the user's fault).
 */
export type CognitoTokenErrorReason = "expired" | "invalid" | "unavailable";

export class CognitoTokenError extends Error {
	readonly reason: CognitoTokenErrorReason;

	constructor(reason: CognitoTokenErrorReason) {
		super(
			reason === "expired"
				? "Cognito access token expired"
				: reason === "unavailable"
					? "Cognito signing keys unavailable"
					: "Cognito access token rejected",
		);
		this.name = "CognitoTokenError";
		this.reason = reason;
	}
}

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type JwksSource = (jwksUri: string) => Promise<Jwks> | Jwks;
let jwksSourceForTests: JwksSource | null = null;

/**
 * Test seam: serve the JWKS from `source` instead of HTTPS (null restores).
 * Resets the verifier cache so the next verification uses it.
 */
export const setCognitoJwksSourceForTests = (
	source: JwksSource | null,
): void => {
	jwksSourceForTests = source;
	verifiers.clear();
};

const createJwksCache = (): SimpleJwksCache => {
	const source = jwksSourceForTests;
	if (source) {
		return new SimpleJwksCache({
			fetcher: {
				fetch: async (uri) => {
					try {
						return new TextEncoder().encode(JSON.stringify(await source(uri)))
							.buffer as ArrayBuffer;
					} catch (error) {
						// Same error class the HTTPS fetcher throws.
						throw new FetchError(
							uri,
							error instanceof Error ? error.message : "JWKS unavailable",
						);
					}
				},
			},
		});
	}
	const timeoutMs = resolveAuthRequestTimeoutMs();
	return new SimpleJwksCache({
		fetcher: new SimpleFetcher({
			defaultRequestOptions: { timeout: timeoutMs, responseTimeout: timeoutMs },
		}),
	});
};

const createVerifier = (config: CognitoConfig) =>
	CognitoJwtVerifier.create(
		{
			userPoolId: config.userPoolId,
			tokenUse: "access",
			clientId: config.clientId,
			// Cognito signs with RS256 only; refuse every other algorithm.
			customJwtCheck: ({ header, jwk }) => {
				if (header.alg !== "RS256" || jwk.kty !== "RSA") {
					throw new Error("unexpected signature algorithm");
				}
			},
		},
		{ jwksCache: createJwksCache() },
	);

/** aws-jwt-verify caches the JWKS per verifier: build one per pool + client. */
const verifiers = new Map<string, ReturnType<typeof createVerifier>>();

const verifierFor = (config: CognitoConfig) => {
	const key = `${config.userPoolId}|${config.clientId}`;
	let verifier = verifiers.get(key);
	if (!verifier) {
		verifier = createVerifier(config);
		verifiers.set(key, verifier);
	}
	return verifier;
};

/** The JWKS could not be fetched or parsed (or a failed fetch is in its penalty window). */
const isJwksUnavailable = (error: unknown): boolean =>
	error instanceof FetchError ||
	error instanceof JwksValidationError ||
	error instanceof JwksNotAvailableInCacheError ||
	error instanceof WaitPeriodNotYetEndedJwkError;

const stringClaim = (payload: JwtPayload, name: string): string | undefined => {
	const value = payload[name];
	return typeof value === "string" && value.trim() !== ""
		? value.trim()
		: undefined;
};

const numberClaim = (payload: JwtPayload, name: string): number | undefined => {
	const value = payload[name];
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
};

const toIdentity = (payload: JwtPayload): CognitoIdentity => {
	const uid = stringClaim(payload, "uid");
	const sub = stringClaim(payload, "sub");
	const username = stringClaim(payload, "username");
	const expiresAt = numberClaim(payload, "exp");
	if (
		!uid ||
		!UUID_PATTERN.test(uid) ||
		payload.role !== "authenticated" ||
		!sub ||
		!username ||
		expiresAt === undefined
	) {
		throw new CognitoTokenError("invalid");
	}
	const firstName = stringClaim(payload, "sb_first_name");
	const lastName = stringClaim(payload, "sb_last_name");
	const fullName = stringClaim(payload, "sb_full_name");
	return {
		uid: uid.toLowerCase(),
		sub,
		username,
		email: stringClaim(payload, "sb_email") ?? null,
		emailVerified: payload.sb_email_verified === true,
		...(firstName ? { firstName } : {}),
		...(lastName ? { lastName } : {}),
		...(fullName ? { fullName } : {}),
		expiresAt,
		authTime:
			numberClaim(payload, "auth_time") ?? numberClaim(payload, "iat") ?? 0,
	};
};

/** Verifies a Cognito access token and returns the identity it carries. */
export const verifyCognitoAccessToken = async (
	token: string,
	config: CognitoConfig = getCognitoConfig(),
): Promise<CognitoIdentity> => {
	let payload: JwtPayload;
	try {
		payload = await verifierFor(config).verify(token);
	} catch (error) {
		throw new CognitoTokenError(
			error instanceof JwtExpiredError
				? "expired"
				: isJwksUnavailable(error)
					? "unavailable"
					: "invalid",
		);
	}
	return toIdentity(payload);
};
