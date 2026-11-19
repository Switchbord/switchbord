/**
 * BORD-1108 (DATA P3): `DB_BACKEND` and the PostgREST bridge configuration.
 *
 * `DB_BACKEND=supabase` (default; unset or empty) keeps today's behaviour.
 * `DB_BACKEND=bridge` reroutes supabase-js PostgREST calls to `BRIDGE_URL`
 * (PostgREST on ECS in front of Aurora) with a server-minted bridge JWT.
 *
 * Every misconfiguration throws a `DbBackendConfigError` when the client is
 * created: the bridge mode never falls back to Supabase, because a fallback
 * would split writes across two databases. Error messages name the variable
 * and the rule, never the configured value (it may be a secret, or a URL
 * with credentials).
 */

export type DbBackend = "supabase" | "bridge";

/** `process.env` or an equivalent record (tests inject one). */
export type DbBackendEnv = Readonly<Record<string, string | undefined>>;

export class DbBackendConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DbBackendConfigError";
	}
}

export const BRIDGE_JWT_SECRET_MIN_LENGTH = 32;
export const BRIDGE_JWT_TTL_DEFAULT_SECONDS = 300;
export const BRIDGE_JWT_TTL_MIN_SECONDS = 60;
export const BRIDGE_JWT_TTL_MAX_SECONDS = 900;

/** Hosts allowed over plain http (loopback); `*.internal` is allowed too (VPC). */
const PLAIN_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const REST_PATH = "/rest/v1";

export const resolveDbBackend = (
	env: DbBackendEnv = process.env,
): DbBackend => {
	const value = env.DB_BACKEND?.trim() ?? "";
	if (value === "" || value === "supabase") {
		return "supabase";
	}
	if (value === "bridge") {
		return "bridge";
	}
	throw new DbBackendConfigError(
		'DB_BACKEND must be unset, "supabase" or "bridge"',
	);
};

export interface BridgeJwtConfig {
	/** Non-enumerable: never part of JSON.stringify / util.inspect output. */
	readonly secret: string;
	readonly ttlSeconds: number;
}

export interface BridgeConfig extends BridgeJwtConfig {
	/** Normalised bridge base URL without a trailing slash. */
	readonly baseUrl: string;
	/** `${baseUrl}/rest/v1` — PostgREST behind the bridge's prefix proxy. */
	readonly restBase: string;
	/** `${restBase}/` */
	readonly restPrefix: string;
	/** `DB_BRIDGE_TIMING=log`: one timing line per bridge call. */
	readonly timing: boolean;
}

const resolveTtlSeconds = (raw: string | undefined): number => {
	const value = raw?.trim() ?? "";
	if (value === "") {
		return BRIDGE_JWT_TTL_DEFAULT_SECONDS;
	}
	if (!/^-?\d+$/.test(value)) {
		throw new DbBackendConfigError(
			"BRIDGE_JWT_TTL_SECONDS must be an integer number of seconds",
		);
	}
	return Math.min(
		BRIDGE_JWT_TTL_MAX_SECONDS,
		Math.max(BRIDGE_JWT_TTL_MIN_SECONDS, Number.parseInt(value, 10)),
	);
};

const withHiddenSecret = <T extends object>(
	visible: T,
	secret: string,
): T & { readonly secret: string } =>
	Object.defineProperty(visible, "secret", {
		value: secret,
		enumerable: false,
		writable: false,
		configurable: false,
	}) as T & { readonly secret: string };

/** Signing config only (what `mintBridgeJwt` needs); no URL required. */
export const resolveBridgeJwtConfig = (
	env: DbBackendEnv = process.env,
): BridgeJwtConfig => {
	// Used byte-exact (not trimmed): it must equal PostgREST's PGRST_JWT_SECRET.
	const secret = env.BRIDGE_JWT_SECRET ?? "";
	if (secret.length < BRIDGE_JWT_SECRET_MIN_LENGTH) {
		throw new DbBackendConfigError(
			`BRIDGE_JWT_SECRET is missing or shorter than ${BRIDGE_JWT_SECRET_MIN_LENGTH} characters`,
		);
	}
	return withHiddenSecret(
		{ ttlSeconds: resolveTtlSeconds(env.BRIDGE_JWT_TTL_SECONDS) },
		secret,
	);
};

const parseBridgeUrl = (
	raw: string | undefined,
): { baseUrl: string; restBase: string } => {
	const value = raw?.trim() ?? "";
	if (value === "") {
		throw new DbBackendConfigError(
			"BRIDGE_URL is required when DB_BACKEND=bridge",
		);
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new DbBackendConfigError("BRIDGE_URL must be an absolute URL");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new DbBackendConfigError("BRIDGE_URL must be an http(s) URL");
	}
	if (url.username || url.password) {
		throw new DbBackendConfigError("BRIDGE_URL must not contain credentials");
	}
	if (url.search || url.hash || value.includes("?") || value.includes("#")) {
		throw new DbBackendConfigError(
			"BRIDGE_URL must not contain a query string or a fragment",
		);
	}
	const host = url.hostname.toLowerCase();
	// Every label must be non-empty: rejects `.internal`, `a..internal` and a
	// trailing dot, so the checks below see a single spelling of each host.
	if (host.split(".").includes("")) {
		throw new DbBackendConfigError(
			"BRIDGE_URL host must not contain an empty label",
		);
	}
	if (
		url.protocol === "http:" &&
		!PLAIN_HTTP_HOSTS.has(host) &&
		!host.endsWith(".internal")
	) {
		throw new DbBackendConfigError(
			"BRIDGE_URL must use https unless the host is localhost, 127.0.0.1, ::1 or ends with .internal",
		);
	}
	const basePath = url.pathname.replace(/\/+$/, "");
	if (basePath === REST_PATH || basePath.endsWith(REST_PATH)) {
		throw new DbBackendConfigError(
			"BRIDGE_URL must be the bridge base URL, without /rest/v1",
		);
	}
	const baseUrl = `${url.origin}${basePath}`;
	return { baseUrl, restBase: `${baseUrl}${REST_PATH}` };
};

/** Full bridge config; throws on any misconfiguration (fail closed). */
export const resolveBridgeConfig = (
	env: DbBackendEnv = process.env,
): BridgeConfig => {
	const { baseUrl, restBase } = parseBridgeUrl(env.BRIDGE_URL);
	const jwt = resolveBridgeJwtConfig(env);
	return withHiddenSecret(
		{
			baseUrl,
			restBase,
			restPrefix: `${restBase}/`,
			ttlSeconds: jwt.ttlSeconds,
			// A logging switch: only the exact value "log" turns it on.
			timing: env.DB_BRIDGE_TIMING?.trim() === "log",
		},
		jwt.secret,
	);
};
