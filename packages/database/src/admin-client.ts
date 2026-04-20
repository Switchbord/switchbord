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

export const createAdminClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabaseServerKey(env),
	);
};
