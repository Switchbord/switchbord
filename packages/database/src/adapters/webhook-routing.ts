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
 * Whether a phone number id belongs to a given (verified) workspace, with the
 * rule pinned webhook storage applies (recordWebhookEventRow): the phone's
 * active routing row decides; without one, the workspace's own active Meta
 * channel for the phone wins, even when other workspaces have one too (legacy
 * numbers the BORD-720 backfill left unrouted); another workspace's channel
 * alone makes it foreign; no channel anywhere is unknown. Query errors throw.
 */
export type PinnedPhoneRouting =
	| { readonly kind: "owned"; readonly channelId?: string }
	| { readonly kind: "foreign" }
	| { readonly kind: "unknown" };

export const readPinnedPhoneRouting = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly phoneNumberId: string },
): Promise<PinnedPhoneRouting> => {
	// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing not in generated types
	const routing = await (admin as any)
		.from("phone_number_routing")
		.select("workspace_id, channel_id")
		.eq("phone_number_id", input.phoneNumberId)
		.eq("is_active", true)
		.maybeSingle();
	if (routing.error) {
		throw new Error(
			`recordWebhookEventRow: phone routing lookup failed: ${routing.error.message ?? "unknown error"}`,
		);
	}
	if (routing.data) {
		return routing.data.workspace_id === input.workspaceId
			? { kind: "owned", channelId: routing.data.channel_id ?? undefined }
			: { kind: "foreign" };
	}
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const channels = await (admin as any)
		.from("channels")
		.select("workspace_id, id")
		.eq("phone_number_id", input.phoneNumberId)
		.eq("provider", "meta_whatsapp_cloud")
		.eq("is_active", true)
		.order("created_at", { ascending: false });
	if (channels.error) {
		throw new Error(
			`recordWebhookEventRow: channel routing lookup failed: ${channels.error.message ?? "unknown error"}`,
		);
	}
	const rows = (channels.data ?? []) as ReadonlyArray<{
		readonly workspace_id?: string | null;
		readonly id?: string;
	}>;
	const own = rows.find((row) => row.workspace_id === input.workspaceId);
	if (own) return { kind: "owned", channelId: own.id };
	return rows.length > 0 ? { kind: "foreign" } : { kind: "unknown" };
};

/** readPinnedPhoneRouting for ingest: a failed lookup is `error`, never a pass. */
export const lookupPinnedPhoneRoutingInSupabase = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly phoneNumberId: string },
): Promise<PinnedPhoneRouting | { readonly kind: "error" }> => {
	try {
		return await readPinnedPhoneRouting(admin, input);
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
 * Workspaces with an ACTIVE Meta channel on any of these WABAs (one query).
 * Meta webhook ingest uses it to refuse a verified delivery whose
 * account_update names a WABA another workspace owns: the deployed worker
 * still applies MM_LITE_TERMS_SIGNED / AD_ACCOUNT_LINKED by waba_id alone.
 * Inactive (soft-deleted) rows do not count, so a WABA that moved workspaces,
 * or a deactivated copy, cannot block its current owner. Unlike the routing
 * lookups, a shared WABA lists all of its workspaces.
 * TODO: remove with the ingress check once the worker image with the
 * workspace-scoped flip (markWabaMmApiOnboarded) is deployed.
 */
export type WabaOwnersLookup =
	| { readonly kind: "ok"; readonly workspaceIds: readonly string[] }
	| { readonly kind: "error" };

export const listActiveWorkspacesOwningWabasInSupabase = async (
	admin: SupabaseClient<Database>,
	wabaIds: readonly string[],
): Promise<WabaOwnersLookup> => {
	if (wabaIds.length === 0) return { kind: "ok", workspaceIds: [] };
	try {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const channels = await (admin as any)
			.from("channels")
			.select("workspace_id")
			.in("waba_id", [...wabaIds])
			.eq("provider", "meta_whatsapp_cloud")
			.eq("is_active", true);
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
