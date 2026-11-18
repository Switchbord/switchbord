/**
 * BORD-1108 (DATA P3): the fetch layer that implements `DB_BACKEND`.
 *
 * `createDbBackendFetch(baseFetch, identity)` is what supabase-js gets as
 * `global.fetch`:
 * - `DB_BACKEND` unset / `supabase`: returns `baseFetch` itself, so requests
 *   are byte-identical to today's;
 * - `DB_BACKEND=bridge`: requests to `${NEXT_PUBLIC_SUPABASE_URL}/rest/v1/*`
 *   go to `${BRIDGE_URL}/rest/v1/*` (path and query string unchanged) with
 *   `apikey` and `Authorization` removed and `Authorization: Bearer <bridge
 *   JWT for identity>` set, so the Supabase key never leaves for the bridge.
 *   Every other URL (auth/v1, storage/v1, realtime/v1, functions/v1, other
 *   hosts) is passed to `baseFetch` untouched, with the same arguments.
 *
 * The configuration is resolved when the fetch is created and every error
 * throws there (fail closed, never a silent fallback to Supabase).
 * `DB_BRIDGE_TIMING=log` prints one `[db-bridge-timing]` line per bridge call:
 * method, path without the query string (filters can hold phone numbers),
 * status, client ms (until response headers) and the PostgREST
 * `Server-Timing` total. Nothing secret is ever logged.
 */
import {
	type BridgeConfig,
	DbBackendConfigError,
	type DbBackendEnv,
	resolveBridgeConfig,
	resolveDbBackend,
} from "./config";
import { assertBridgeIdentity, type BridgeIdentity, getBridgeJwt } from "./jwt";

export interface DbBackendFetchOptions {
	/** Defaults to `process.env`. */
	readonly env?: DbBackendEnv;
	/**
	 * The Supabase URL the client was created with. Defaults to
	 * `env.NEXT_PUBLIC_SUPABASE_URL` (same local default as `keys()`).
	 */
	readonly supabaseUrl?: string;
}

/** Same default as `keys()` in packages/database/keys.ts. */
const DEFAULT_SUPABASE_URL = "http://127.0.0.1:54321";
const REST_PATH = "rest/v1";

/** `${supabaseUrl}/rest/v1` exactly as supabase-js builds it (no trailing slash). */
const supabaseRestBaseOf = (supabaseUrl: string): URL => {
	const trimmed = supabaseUrl.trim();
	try {
		return new URL(REST_PATH, trimmed.endsWith("/") ? trimmed : `${trimmed}/`);
	} catch {
		throw new DbBackendConfigError(
			"NEXT_PUBLIC_SUPABASE_URL must be an absolute URL",
		);
	}
};

const urlOf = (input: RequestInfo | URL): string => {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;
	return input.url;
};

/**
 * Returns the part after `${supabase}/rest/v1` ("" | "/..." | "?...") when
 * `raw` is a Supabase REST URL, else null. The fast path is the exact string
 * supabase-js produces; the parsed comparison also catches other spellings
 * of the same origin (case, default port), so no REST call can slip through
 * to Supabase in bridge mode.
 */
const restSuffixOf = (raw: string, restBase: URL): string | null => {
	const base = restBase.href;
	if (raw === base) return "";
	if (raw.startsWith(`${base}/`) || raw.startsWith(`${base}?`)) {
		return raw.slice(base.length);
	}
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}
	if (parsed.origin !== restBase.origin) return null;
	if (parsed.pathname === restBase.pathname) return parsed.search;
	if (parsed.pathname.startsWith(`${restBase.pathname}/`)) {
		return `${parsed.pathname.slice(restBase.pathname.length)}${parsed.search}`;
	}
	return null;
};

const roundMs = (ms: number): number => Math.round(ms * 10) / 10;

/** Sum of the `dur=` values of a PostgREST Server-Timing header (or its `total`). */
export const serverTimingTotalMs = (header: string | null): number | null => {
	if (!header) return null;
	let sum = 0;
	let found = false;
	for (const metric of header.split(",")) {
		const [name, ...params] = metric.trim().split(";");
		const dur = params
			.map((param) => param.trim())
			.find((param) => param.startsWith("dur="));
		if (!dur) continue;
		const value = Number(dur.slice("dur=".length));
		if (!Number.isFinite(value)) continue;
		if (name.trim() === "total") return roundMs(value);
		sum += value;
		found = true;
	}
	return found ? roundMs(sum) : null;
};

const nowMs = (): number => globalThis.performance?.now?.() ?? Date.now();

const logBridgeTiming = (line: {
	method: string;
	path: string;
	status: number | "error";
	client_ms: number;
	server_ms: number | null;
}) => {
	console.info("[db-bridge-timing]", JSON.stringify(line));
};

const createBridgeFetch = (
	baseFetch: typeof fetch,
	identity: BridgeIdentity,
	config: BridgeConfig,
	restBase: URL,
): typeof fetch => {
	const bridgeFetch = async (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const suffix = restSuffixOf(urlOf(input), restBase);
		if (suffix === null) {
			return baseFetch(input, init);
		}
		const target = `${config.restBase}${suffix}`;
		const request = input instanceof Request ? input : undefined;
		// fetch semantics: init.headers, when given, replaces the Request's own.
		const headers = new Headers(init?.headers ?? request?.headers);
		headers.delete("apikey");
		headers.delete("authorization");
		headers.set("Authorization", `Bearer ${getBridgeJwt(identity, config)}`);
		const nextInit: RequestInit = { ...init, headers };
		const nextInput = request ? new Request(target, request) : target;
		if (!config.timing) {
			return baseFetch(nextInput, nextInit);
		}
		const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
		const path = `/${REST_PATH}${suffix.split("?")[0]}`;
		const startedAt = nowMs();
		try {
			const response = await baseFetch(nextInput, nextInit);
			logBridgeTiming({
				method,
				path,
				status: response.status,
				client_ms: roundMs(nowMs() - startedAt),
				server_ms: serverTimingTotalMs(response.headers.get("server-timing")),
			});
			return response;
		} catch (error) {
			logBridgeTiming({
				method,
				path,
				status: "error",
				client_ms: roundMs(nowMs() - startedAt),
				server_ms: null,
			});
			throw error;
		}
	};
	return bridgeFetch as typeof fetch;
};

/**
 * The supabase-js `global.fetch` for `DB_BACKEND`. Supabase mode returns
 * `baseFetch` itself (the identity is not used). Bridge mode validates the
 * whole configuration and the identity now and throws a DbBackendConfigError
 * on any problem.
 *
 * AUTH builds its user-scoped client with
 * `global.fetch = createDbBackendFetch(fetch, { role: "authenticated", sub: uid })`.
 */
export const createDbBackendFetch = (
	baseFetch: typeof fetch,
	identity: BridgeIdentity,
	options: DbBackendFetchOptions = {},
): typeof fetch => {
	const env = options.env ?? process.env;
	if (resolveDbBackend(env) === "supabase") {
		return baseFetch;
	}
	const config = resolveBridgeConfig(env);
	const valid = assertBridgeIdentity(identity);
	const restBase = supabaseRestBaseOf(
		options.supabaseUrl ??
			env.NEXT_PUBLIC_SUPABASE_URL?.trim() ??
			DEFAULT_SUPABASE_URL,
	);
	// Mint once now: a bad identity/secret fails here, not on the first query.
	getBridgeJwt(valid, config);
	return createBridgeFetch(baseFetch, valid, config, restBase);
};
