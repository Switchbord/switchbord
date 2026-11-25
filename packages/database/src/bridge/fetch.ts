/**
 * BORD-1108 (DATA P3): the fetch layer that implements `DB_BACKEND`.
 *
 * `createDbBackendFetch(baseFetch, identity)` is what supabase-js gets as
 * `global.fetch`:
 * - `DB_BACKEND` unset / `supabase`: returns `baseFetch` itself, so requests
 *   are byte-identical to today's;
 * - `DB_BACKEND=bridge`: requests to `${NEXT_PUBLIC_SUPABASE_URL}/rest/v1/*`
 *   go to `${BRIDGE_URL}/rest/v1/*` with `apikey` and `Authorization`
 *   removed, `Authorization: Bearer <bridge JWT for identity>` set and
 *   `redirect: "error"`, so the Supabase key never leaves for the bridge and
 *   a redirect never replays a request elsewhere. The match is decided on
 *   the normalised URL (any spelling of the Supabase REST URL counts); the
 *   path is the normalised remainder and the query string is byte-exact.
 *   A rewritten URL that would resolve outside `${BRIDGE_URL}/rest/v1` is
 *   rejected (TypeError) before anything is sent. Every other URL (auth/v1,
 *   storage/v1, realtime/v1, functions/v1, other hosts) is passed to
 *   `baseFetch` untouched, with the same arguments.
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

/**
 * What decides "is this a Supabase REST call", taken from the WHATWG-parsed
 * URL (`new URL()` already lower-cases scheme and host, elides the default
 * port and resolves dot segments, `%2e` included). On top of that the host
 * loses one trailing dot, and the path gets the equivalences an HTTP server
 * may apply before routing: %-encoded unreserved characters decoded
 * (RFC 3986 §6.2.2.2) and repeated slashes collapsed (nginx merge_slashes).
 * Reserved escapes such as %2F are kept (not equivalent under RFC 3986) and
 * the path stays case-sensitive.
 */
type RestMatch = {
	readonly protocol: string;
	readonly host: string;
	readonly port: string;
	readonly path: string;
};

const UNRESERVED = /^[A-Za-z0-9._~-]$/;

const decodeUnreserved = (path: string): string =>
	path.replace(/%([0-9A-Fa-f]{2})/g, (encoded, hex: string) => {
		const char = String.fromCharCode(Number.parseInt(hex, 16));
		return UNRESERVED.test(char) ? char : encoded;
	});

const restMatchOf = (url: URL): RestMatch => ({
	protocol: url.protocol,
	host: url.hostname.toLowerCase().replace(/\.$/, ""),
	port: url.port,
	path: decodeUnreserved(url.pathname).replace(/\/{2,}/g, "/"),
});

/** `${supabaseUrl}/rest/v1` as supabase-js builds it, in matching form. */
const supabaseRestOf = (supabaseUrl: string): RestMatch => {
	const trimmed = supabaseUrl.trim();
	let restBase: URL;
	try {
		restBase = new URL(
			REST_PATH,
			trimmed.endsWith("/") ? trimmed : `${trimmed}/`,
		);
	} catch {
		throw new DbBackendConfigError(
			"NEXT_PUBLIC_SUPABASE_URL must be an absolute URL",
		);
	}
	return restMatchOf(restBase);
};

/** The URL fetch would request (fetch stringifies anything but a Request). */
const urlOf = (input: RequestInfo | URL): string =>
	input instanceof Request ? input.url : String(input);

/** The query as `href` serialises it: "" without one, "?" for an empty one. */
const queryOf = (url: URL): string => {
	const { href } = url;
	const hashAt = href.indexOf("#");
	const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt);
	const queryAt = beforeHash.indexOf("?");
	return queryAt === -1 ? "" : beforeHash.slice(queryAt);
};

/**
 * Returns the part after `${supabase}/rest/v1` ("" or "/...", then the query)
 * when `input` is a Supabase REST URL, else null. The decision and the path
 * part use the normalised URL (see RestMatch); the query is byte-exact.
 */
const restSuffixOf = (
	input: RequestInfo | URL,
	supabaseRest: RestMatch,
): string | null => {
	let url: URL;
	try {
		url = new URL(urlOf(input));
	} catch {
		return null;
	}
	const candidate = restMatchOf(url);
	if (
		candidate.protocol !== supabaseRest.protocol ||
		candidate.host !== supabaseRest.host ||
		candidate.port !== supabaseRest.port
	) {
		return null;
	}
	const { path } = candidate;
	if (path !== supabaseRest.path && !path.startsWith(`${supabaseRest.path}/`)) {
		return null;
	}
	return `${path.slice(supabaseRest.path.length)}${queryOf(url)}`;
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
	supabaseRest: RestMatch,
): typeof fetch => {
	const bridgeFetch = async (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const suffix = restSuffixOf(input, supabaseRest);
		if (suffix === null) {
			return baseFetch(input, init);
		}
		const target = `${config.restBase}${suffix}`;
		// decodeUnreserved can spell new escapes ("%%32%65" -> "%2e") that fetch
		// resolves as dot segments: the target must stay under BRIDGE_URL.
		const { href } = new URL(target);
		if (
			href !== config.restBase &&
			!href.startsWith(config.restPrefix) &&
			!href.startsWith(`${config.restBase}?`)
		) {
			throw new TypeError("DB_BACKEND=bridge: the REST path leaves BRIDGE_URL");
		}
		const request = input instanceof Request ? input : undefined;
		// fetch semantics: init.headers, when given, replaces the Request's own.
		const headers = new Headers(init?.headers ?? request?.headers);
		headers.delete("apikey");
		// Redundant with set() (case-insensitive replace); kept as defence in depth.
		headers.delete("authorization");
		headers.set("Authorization", `Bearer ${getBridgeJwt(identity, config)}`);
		// PostgREST and the gateway never redirect a valid call: fail instead of
		// replaying the method and body to wherever a Location points.
		const nextInit: RequestInit = { ...init, headers, redirect: "error" };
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
	const supabaseRest = supabaseRestOf(
		options.supabaseUrl ??
			env.NEXT_PUBLIC_SUPABASE_URL?.trim() ??
			DEFAULT_SUPABASE_URL,
	);
	// Mint once now: a bad identity/secret fails here, not on the first query.
	getBridgeJwt(valid, config);
	return createBridgeFetch(baseFetch, valid, config, supabaseRest);
};
