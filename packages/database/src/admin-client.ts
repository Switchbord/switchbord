/**
 * Standalone admin client factory.
 *
 * This module exports `createAdminClient()` with ZERO imports from other src/
 * modules — it only depends on `../keys` and `@supabase/supabase-js`.
 * This eliminates the circular-import concern that caused 6+ duplicate
 * client factories to proliferate across the codebase.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { keys, resolveSupabaseServerKey } from "../keys";
import type { Database } from "../types";
import { createDbBackendFetch } from "./bridge";
import {
	instrumentedSupabaseFetch,
	runOutsideRequestScope,
} from "./request-scope";

/**
 * Singleton admin client. The Supabase JS client maintains an internal
 * HTTP connection pool (fetch + keepalive). Creating a new client on every
 * call leaks connections — under the worker's 30 concurrent loops, this
 * caused a memory leak that climbed to ~3.4GB and crashed the process
 * every few hours (classic sawtooth OOM pattern).
 *
 * The client is stateless (it reads env vars at construction and makes
 * stateless HTTP calls), so a single shared instance is safe across
 * concurrent callers.
 *
 * BORD-1088: `instrumentedSupabaseFetch` is the global fetch unless a request
 * scope is active (see request-scope.ts); then it also counts the call.
 * The client is created OUTSIDE any request scope: auth-js starts a 30 s
 * auto-refresh interval at construction, and an interval registered inside a
 * scope keeps that first request's scope (one tenant's memo) alive for the
 * lifetime of the instance.
 *
 * BORD-1108: `createDbBackendFetch` implements DB_BACKEND. Unset/`supabase`
 * (default) returns `instrumentedSupabaseFetch` itself, so requests are
 * byte-identical to before. `bridge` sends only /rest/v1 calls to BRIDGE_URL
 * with a service_role bridge JWT (auth.admin, storage, realtime broadcast and
 * functions still go to NEXT_PUBLIC_SUPABASE_URL unchanged) and throws here
 * on any misconfiguration instead of falling back to Supabase.
 */
let cachedClient: SupabaseClient<Database> | null = null;

export const createAdminClient = (): SupabaseClient<Database> => {
	if (cachedClient) return cachedClient;
	const env = keys();
	const backendFetch = createDbBackendFetch(
		instrumentedSupabaseFetch,
		{ role: "service_role" },
		{ supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL },
	);
	cachedClient = runOutsideRequestScope(() =>
		createClient<Database>(
			env.NEXT_PUBLIC_SUPABASE_URL,
			resolveSupabaseServerKey(env),
			{ global: { fetch: backendFetch } },
		),
	);
	return cachedClient;
};
