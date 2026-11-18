/**
 * `@repo/database/bridge` (BORD-1108, DATA P3): the DB_BACKEND switch for
 * supabase-js clients. Stable API for sibling workstreams (ADR data.md §2):
 * - `resolveDbBackend(env?)` → "supabase" | "bridge" (throws on other values);
 * - `mintBridgeJwt({ role, sub? }, env?)` → HS256 bridge JWT (cached);
 * - `createDbBackendFetch(baseFetch, { role, sub? })` → supabase-js
 *   `global.fetch` (`baseFetch` itself when DB_BACKEND=supabase).
 * Server-only (node:crypto, process.env).
 */
export {
	BRIDGE_JWT_SECRET_MIN_LENGTH,
	BRIDGE_JWT_TTL_DEFAULT_SECONDS,
	BRIDGE_JWT_TTL_MAX_SECONDS,
	BRIDGE_JWT_TTL_MIN_SECONDS,
	type BridgeConfig,
	type BridgeJwtConfig,
	type DbBackend,
	DbBackendConfigError,
	type DbBackendEnv,
	resolveBridgeConfig,
	resolveBridgeJwtConfig,
	resolveDbBackend,
} from "./config";
export {
	createDbBackendFetch,
	type DbBackendFetchOptions,
	serverTimingTotalMs,
} from "./fetch";
export {
	BRIDGE_JWT_AUDIENCE,
	BRIDGE_JWT_ISSUER,
	BRIDGE_JWT_REFRESH_MARGIN_SECONDS,
	BRIDGE_ROLES,
	type BridgeIdentity,
	type BridgeRole,
	clearBridgeJwtCache,
	mintBridgeJwt,
} from "./jwt";
