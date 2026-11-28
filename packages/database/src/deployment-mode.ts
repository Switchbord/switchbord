import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../keys";
import type { Database } from "../types";
import { createAdminClient } from "./admin-client";

// SELF_HOSTED=true makes the env credentials (WHATSAPP_META_ACCESS_TOKEN,
// WEBHOOK_SIGNATURE_SECRET) stand in for a workspace's own Vault credentials,
// and relaxes hosted-only routing checks (signal discovery may create the
// channel of a new number; a first routing claim needs no Meta proof). That is
// safe with ONE tenant only. Set by mistake on a multi-tenant deployment, it
// would make the platform token every workspace's token.
//
// Fail safe: the single-tenant relaxations apply only while SELF_HOSTED=true
// AND the database holds at most one workspace. A deployment with no Supabase
// configuration has no tenants to mix and counts as single tenant. A failed
// count is "not single tenant" (hosted behaviour). The answer is cached for
// CACHE_MS per process.

const CACHE_MS = 60_000;

let cached:
	| { readonly value: boolean; readonly at: number; readonly key: string }
	| undefined;
let warned = false;

const hasSupabaseConfig = () => {
	const env = keys();
	return Boolean(
		env.NEXT_PUBLIC_SUPABASE_URL &&
			(env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY),
	);
};

/** Test seam: forget the cached answer. */
export const resetDeploymentModeCache = () => {
	cached = undefined;
	warned = false;
};

/** Env-only part of the decision (no database read). */
export const isSelfHostedFlagSet = () => keys().SELF_HOSTED === "true";

export const isSingleTenantSelfHosted = async (
	admin?: SupabaseClient<Database>,
): Promise<boolean> => {
	if (!isSelfHostedFlagSet()) return false;
	if (!admin && !hasSupabaseConfig()) return true;

	const now = Date.now();
	const key = keys().NEXT_PUBLIC_SUPABASE_URL ?? "";
	if (cached && cached.key === key && now - cached.at < CACHE_MS) {
		return cached.value;
	}

	let value = false;
	try {
		const client = admin ?? createAdminClient();
		const result = await client
			.from("workspaces")
			.select("id", { count: "exact", head: true });
		value =
			!result.error && typeof result.count === "number" && result.count <= 1;
	} catch {
		value = false;
	}
	cached = { value, at: now, key };
	if (!value && !warned) {
		warned = true;
		console.warn(
			JSON.stringify({
				event: "deployment_mode.self_hosted_refused",
				reason:
					"SELF_HOSTED=true but the database holds more than one workspace (or could not be counted): env credentials and single-tenant relaxations stay off",
			}),
		);
	}
	return value;
};
