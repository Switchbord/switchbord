import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

/**
 * BORD-1131: which workspace owns a Meta webhook's phone_number_id / WABA id.
 *
 * `error` (a query error or a thrown client) is never reported as
 * `not_found`: Meta webhook ingest may let the untrusted `?w=` hint choose
 * the signing secret only when no workspace owns the identifier, and must
 * return a retriable response when the lookup itself failed.
 */
export type WebhookWorkspaceLookup =
	| { readonly kind: "found"; readonly workspaceId: string }
	| { readonly kind: "not_found" }
	| { readonly kind: "error" };

const NOT_FOUND: WebhookWorkspaceLookup = { kind: "not_found" };
const LOOKUP_ERROR: WebhookWorkspaceLookup = { kind: "error" };

type WorkspaceRow = { readonly workspace_id?: string | null };

/** Exactly one workspace → found; none, or several (ambiguous) → not_found. */
const fromWorkspaceRows = (
	rows: readonly WorkspaceRow[],
): WebhookWorkspaceLookup => {
	const [only, ...others] = [
		...new Set(
			rows
				.map((row) => row.workspace_id)
				.filter((id): id is string => Boolean(id)),
		),
	];
	return only && others.length === 0
		? { kind: "found", workspaceId: only }
		: NOT_FOUND;
};

/**
 * BORD-298: phone_number_routing first, then the active Meta channels.
 * `channels` is unique per (workspace_id, phone_number_id), so several active
 * rows mean several workspaces: ambiguous, reported as not_found (as before).
 */
export const lookupWorkspaceByPhoneNumberIdInSupabase = async (
	admin: SupabaseClient<Database>,
	phoneNumberId: string,
): Promise<WebhookWorkspaceLookup> => {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing not in generated types
		const routing = await (admin as any)
			.from("phone_number_routing")
			.select("workspace_id")
			.eq("phone_number_id", phoneNumberId)
			.eq("is_active", true)
			.maybeSingle();
		if (routing.error) {
			return LOOKUP_ERROR;
		}
		if (routing.data?.workspace_id) {
			return { kind: "found", workspaceId: routing.data.workspace_id };
		}
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const channels = await (admin as any)
			.from("channels")
			.select("workspace_id")
			.eq("phone_number_id", phoneNumberId)
			.eq("provider", "meta_whatsapp_cloud")
			.eq("is_active", true);
		if (channels.error) {
			return LOOKUP_ERROR;
		}
		return fromWorkspaceRows(channels.data ?? []);
	} catch {
		return LOOKUP_ERROR;
	}
};

/**
 * Template lifecycle webhooks carry the WABA id. Found only when every active
 * Meta channel of the WABA is in one workspace; a shared WABA is not_found.
 */
export const lookupWorkspaceByWabaIdInSupabase = async (
	admin: SupabaseClient<Database>,
	wabaId: string,
): Promise<WebhookWorkspaceLookup> => {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const channels = await (admin as any)
			.from("channels")
			.select("workspace_id")
			.eq("waba_id", wabaId)
			.eq("provider", "meta_whatsapp_cloud")
			.eq("is_active", true);
		if (channels.error) {
			return LOOKUP_ERROR;
		}
		return fromWorkspaceRows(channels.data ?? []);
	} catch {
		return LOOKUP_ERROR;
	}
};

/**
 * Every workspace that has a Meta channel on this WABA, active or not. Meta
 * webhook ingest refuses a verified delivery that references a WABA owned by
 * any workspace other than the one that verified it (the worker's
 * account_update handling writes by WABA). Unlike the routing lookups, a
 * shared WABA lists all of its workspaces instead of reading as not_found.
 */
export type WabaOwnersLookup =
	| { readonly kind: "ok"; readonly workspaceIds: readonly string[] }
	| { readonly kind: "error" };

export const listWorkspacesOwningWabaInSupabase = async (
	admin: SupabaseClient<Database>,
	wabaId: string,
): Promise<WabaOwnersLookup> => {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const channels = await (admin as any)
			.from("channels")
			.select("workspace_id")
			.eq("waba_id", wabaId)
			.eq("provider", "meta_whatsapp_cloud");
		if (channels.error) {
			return { kind: "error" };
		}
		const workspaceIds = [
			...new Set(
				((channels.data ?? []) as WorkspaceRow[])
					.map((row) => row.workspace_id)
					.filter((id): id is string => Boolean(id)),
			),
		];
		return { kind: "ok", workspaceIds };
	} catch {
		return { kind: "error" };
	}
};
