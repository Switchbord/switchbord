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
 */
let cachedClient: SupabaseClient<Database> | null = null;

export const createAdminClient = (): SupabaseClient<Database> => {
	if (cachedClient) return cachedClient;
	const env = keys();
	cachedClient = runOutsideRequestScope(() =>
		createClient<Database>(
			env.NEXT_PUBLIC_SUPABASE_URL,
			resolveSupabaseServerKey(env),
			{ global: { fetch: instrumentedSupabaseFetch } },
		),
	);
	return cachedClient;
};
