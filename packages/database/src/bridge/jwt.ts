/**
 * BORD-1108 (DATA P3): bridge JWTs (HS256, node:crypto only).
 *
 * Claims: `{ iss: "sb12-app", aud: "sb12-bridge", role, sub?, iat, exp }`,
 * `exp = iat + BRIDGE_JWT_TTL_SECONDS`. PostgREST on the bridge verifies the
 * signature with the same secret, checks `aud` and runs the request as
 * `role`; `auth.uid()` reads `sub` (contract C1: the auth.users UUID).
 *
 * Tokens are cached per (role, sub) and re-minted 60 s before `exp`, so a
 * token attached to a request always has at least 60 s left.
 */
import { createHmac } from "node:crypto";
import {
	type BridgeJwtConfig,
	DbBackendConfigError,
	type DbBackendEnv,
	resolveBridgeJwtConfig,
} from "./config";

export type BridgeRole = "service_role" | "authenticated" | "anon";

export interface BridgeIdentity {
	readonly role: BridgeRole;
	/** auth.users id (UUID). Required for `authenticated`, optional otherwise. */
	readonly sub?: string;
}

/** Frozen: the allowlist cannot be widened at runtime (e.g. a `push`). */
export const BRIDGE_ROLES: readonly BridgeRole[] = Object.freeze([
	"service_role",
	"authenticated",
	"anon",
] as const);
export const BRIDGE_JWT_ISSUER = "sb12-app";
export const BRIDGE_JWT_AUDIENCE = "sb12-bridge";
export const BRIDGE_JWT_REFRESH_MARGIN_SECONDS = 60;

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Bound on cached tokens (one per user for authenticated clients). */
const MAX_CACHED_TOKENS = 1000;

/** Throws a DbBackendConfigError unless the identity is allowed (values are never echoed). */
export const assertBridgeIdentity = (
	identity: BridgeIdentity,
): BridgeIdentity => {
	const role = identity?.role;
	if (!BRIDGE_ROLES.includes(role)) {
		throw new DbBackendConfigError(
			"bridge JWT role must be service_role, authenticated or anon",
		);
	}
	const sub = identity.sub;
	if (sub === undefined && role !== "authenticated") {
		return { role };
	}
	if (typeof sub !== "string" || !UUID_PATTERN.test(sub)) {
		throw new DbBackendConfigError(
			role === "authenticated"
				? "bridge JWT sub (a UUID) is required for role authenticated"
				: "bridge JWT sub must be a UUID",
		);
	}
	return { role, sub };
};

const base64UrlJson = (value: unknown): string =>
	Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

const HEADER = base64UrlJson({ alg: "HS256", typ: "JWT" });

/** Uncached signer; `identity` must already be validated. */
const signBridgeJwt = (
	identity: BridgeIdentity,
	config: BridgeJwtConfig,
	iat: number,
): string => {
	const payload = base64UrlJson({
		iss: BRIDGE_JWT_ISSUER,
		aud: BRIDGE_JWT_AUDIENCE,
		role: identity.role,
		...(identity.sub === undefined ? {} : { sub: identity.sub }),
		iat,
		exp: iat + config.ttlSeconds,
	});
	const signature = createHmac("sha256", config.secret)
		.update(`${HEADER}.${payload}`)
		.digest("base64url");
	return `${HEADER}.${payload}.${signature}`;
};

type CachedToken = { readonly token: string; readonly refreshAtMs: number };

let cache: {
	readonly secret: string;
	readonly ttlSeconds: number;
	readonly tokens: Map<string, CachedToken>;
} | null = null;

/** Drops every cached token (tests; also safe after a secret rotation). */
export const clearBridgeJwtCache = (): void => {
	cache = null;
};

const tokensFor = (config: BridgeJwtConfig): Map<string, CachedToken> => {
	// A different secret or TTL never serves a token minted with the old one.
	if (
		!cache ||
		cache.secret !== config.secret ||
		cache.ttlSeconds !== config.ttlSeconds
	) {
		cache = {
			secret: config.secret,
			ttlSeconds: config.ttlSeconds,
			tokens: new Map(),
		};
	}
	return cache.tokens;
};

/** Cached bridge JWT for an identity and a resolved config. */
export const getBridgeJwt = (
	identity: BridgeIdentity,
	config: BridgeJwtConfig,
): string => {
	const valid = assertBridgeIdentity(identity);
	const tokens = tokensFor(config);
	const key = `${valid.role}\u0000${valid.sub ?? ""}`;
	const nowMs = Date.now();
	const cached = tokens.get(key);
	if (cached && nowMs < cached.refreshAtMs) {
		return cached.token;
	}
	const iat = Math.floor(nowMs / 1000);
	const token = signBridgeJwt(valid, config, iat);
	if (tokens.size >= MAX_CACHED_TOKENS) {
		for (const [cachedKey, entry] of tokens) {
			if (entry.refreshAtMs <= nowMs) tokens.delete(cachedKey);
		}
		if (tokens.size >= MAX_CACHED_TOKENS) tokens.clear();
	}
	tokens.set(key, {
		token,
		refreshAtMs:
			(iat + config.ttlSeconds - BRIDGE_JWT_REFRESH_MARGIN_SECONDS) * 1000,
	});
	return token;
};

/**
 * Mints (or returns the cached) bridge JWT for `identity`, signed with
 * BRIDGE_JWT_SECRET. Throws a DbBackendConfigError on a missing/short secret,
 * a bad TTL, a role outside the allowlist or a non-UUID sub.
 */
export const mintBridgeJwt = (
	identity: BridgeIdentity,
	env: DbBackendEnv = process.env,
): string => getBridgeJwt(identity, resolveBridgeJwtConfig(env));
