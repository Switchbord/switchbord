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
// Fail safe. With SELF_HOSTED=true the relaxations apply ("single_tenant"):
//   - when SELF_HOSTED_WORKSPACE_ID is set: to that workspace only;
//   - otherwise while at most ONE workspace has members. The initial schema
//     seeds a member-less "default" workspace and /create-workspace adds the
//     real one, so member-less workspaces are not counted.
// Anything else (two workspaces with members, another workspace than
// SELF_HOSTED_WORKSPACE_ID, a count that failed) is "self_hosted_refused":
// hosted behaviour, logged on every decision so the misconfiguration is loud,
// and webhook ingest answers 503 (retried) instead of storing deliveries it
// cannot verify. A deployment without Supabase configuration has no tenants
// to mix and counts as single tenant. Only a successful count is cached, for
// CACHE_MS.

export type DeploymentMode = "hosted" | "single_tenant" | "self_hosted_refused";

const CACHE_MS = 5_000;

let cached:
	| {
			readonly singleTenant: boolean;
			readonly at: number;
			readonly key: string;
	  }
	| undefined;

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
};

/** Env-only part of the decision (no database read). */
export const isSelfHostedFlagSet = () => keys().SELF_HOSTED === "true";

const logRefused = (reason: string, workspaceId?: string) => {
	console.error(
		JSON.stringify({
			level: "error",
			event: "deployment_mode.self_hosted_refused",
			reason,
			workspace_id: workspaceId ?? null,
			effect:
				"SELF_HOSTED=true is ignored: env credentials and single-tenant relaxations are off, webhook ingest answers 503 for deliveries it cannot verify",
		}),
	);
};

/** At most one workspace has members (the seeded "default" one has none). */
const countsAsSingleTenant = async (
	admin: SupabaseClient<Database>,
): Promise<boolean> => {
	const first = await admin
		.from("workspace_members")
		.select("workspace_id")
		.limit(1)
		.maybeSingle();
	if (first.error) throw new Error(first.error.message);
	const workspaceId = (first.data as { workspace_id?: string } | null)
		?.workspace_id;
	if (!workspaceId) return true;
	const other = await admin
		.from("workspace_members")
		.select("workspace_id")
		.neq("workspace_id", workspaceId)
		.limit(1)
		.maybeSingle();
	if (other.error) throw new Error(other.error.message);
	return !other.data;
};

export const resolveDeploymentMode = async (
	admin?: SupabaseClient<Database>,
	workspaceId?: string,
): Promise<DeploymentMode> => {
	if (!isSelfHostedFlagSet()) return "hosted";

	const pinned = process.env.SELF_HOSTED_WORKSPACE_ID?.trim();
	if (pinned) {
		if (!workspaceId || workspaceId === pinned) return "single_tenant";
		logRefused("workspace_is_not_SELF_HOSTED_WORKSPACE_ID", workspaceId);
		return "self_hosted_refused";
	}
	if (!admin && !hasSupabaseConfig()) return "single_tenant";

	const now = Date.now();
	const key = keys().NEXT_PUBLIC_SUPABASE_URL ?? "";
	let singleTenant: boolean;
	if (cached && cached.key === key && now - cached.at < CACHE_MS) {
		singleTenant = cached.singleTenant;
	} else {
		try {
			singleTenant = await countsAsSingleTenant(admin ?? createAdminClient());
			cached = { singleTenant, at: now, key };
		} catch {
			// Never cached: the next call counts again.
			logRefused("workspace_count_failed", workspaceId);
			return "self_hosted_refused";
		}
	}
	if (!singleTenant) {
		logRefused("several_workspaces_have_members", workspaceId);
		return "self_hosted_refused";
	}
	return "single_tenant";
};

export const isSingleTenantSelfHosted = async (
	admin?: SupabaseClient<Database>,
	workspaceId?: string,
): Promise<boolean> =>
	(await resolveDeploymentMode(admin, workspaceId)) === "single_tenant";
