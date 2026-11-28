// BORD-849: Meta Marketing API credential storage + validation.
//
// Stores the per-workspace ads token in Vault under kind 'meta-ads-token'
// (or records that the existing 'meta-access-token' is reused), persists the
// ad-account id on the workspace's primary WhatsApp channel, and validates the
// credential against the Meta Graph Marketing API.
//
// SECURITY: the token is ONLY ever sent to Meta via the Authorization header —
// never in the URL, never in logs. Error bodies from Meta are sliced and the
// token is never echoed back to the caller. Only a masked hint + validation
// outcome are returned to the client.

import { META_API_VERSION_DEFAULT } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "../vault-store";

const GRAPH_BASE = "https://graph.facebook.com";
const AD_ACCOUNT_PATTERN = /^act_[0-9]+$/;

export type MetaAdsCredentialInput = {
	readonly workspaceId: string;
	readonly actorUserId?: string;
	readonly metaAdAccountId: string;
	/** New ads token to store under kind 'meta-ads-token'. */
	readonly adsToken?: string;
	/** When true, reuse the workspace 'meta-access-token' instead of a dedicated ads token. */
	readonly reuseWhatsappToken?: boolean;
};

export type MetaAdsCredentialResult = {
	readonly ok: boolean;
	/** Masked hint for the token actually used (never the token itself). */
	readonly maskedHint: string | null;
	readonly tokenSource: "meta-ads-token" | "meta-access-token" | "none";
	readonly adAccountId: string;
	readonly validationStatus: "valid" | "invalid" | "unknown";
	readonly errorCode?: string;
};

/** What the settings panel shows on load. Never contains a token. */
export type MetaAdsCredentialState = {
	readonly adAccountId: string | null;
	readonly maskedHint: string | null;
	readonly tokenSource: "meta-ads-token" | "meta-access-token" | "none";
	readonly validationStatus: "valid" | "invalid" | "unknown" | null;
};

const maskHint = (value: string): string => {
	const trimmed = value.trim();
	if (trimmed.length <= 4) {
		return "••••";
	}
	return `••••${trimmed.slice(-4)}`;
};

type MetaErrorBody = {
	error?: {
		code?: number;
		message?: string;
		type?: string;
	};
};

const parseMetaError = (body: string): MetaErrorBody | null => {
	try {
		return JSON.parse(body) as MetaErrorBody;
	} catch {
		return null;
	}
};

/**
 * Validate an ad account by listing one campaign. The token travels only in the
 * Authorization header. Returns a coarse outcome; the raw Meta body is sliced
 * and never surfaced verbatim to clients.
 */
const validateAdAccount = async (
	adAccountId: string,
	token: string,
): Promise<{
	status: "valid" | "invalid";
	errorCode?: string;
	responseCode?: number;
	errorType?: string;
}> => {
	// SECURITY: token in header only — never in the URL (BORD-849 / BORD-405 pattern).
	const url = `${GRAPH_BASE}/${META_API_VERSION_DEFAULT}/${encodeURIComponent(
		adAccountId,
	)}/campaigns?fields=${encodeURIComponent("id,name")}&limit=1`;
	let response: Response;
	try {
		response = await fetch(url, {
			cache: "no-store",
			headers: { Authorization: `Bearer ${token}` },
		});
	} catch {
		return {
			status: "invalid",
			errorCode: "meta_ads_validation_network_error",
		};
	}
	const text = await response.text();
	if (!response.ok) {
		const parsed = parseMetaError(text.slice(0, 1000));
		const code = parsed?.error?.code;
		return {
			status: "invalid",
			errorCode:
				typeof code === "number"
					? `meta_graph_${code}`
					: "meta_ads_validation_failed",
			responseCode: response.status,
			errorType: parsed?.error?.type,
		};
	}
	return { status: "valid", responseCode: response.status };
};

/**
 * Persist (and validate) the workspace Marketing API credential.
 *
 * - When `adsToken` is provided, it is written to Vault under 'meta-ads-token'.
 * - When `reuseWhatsappToken` is true, no token is written; the stored
 *   'meta-access-token' is used for validation.
 * - The ad-account id is stored on the primary WhatsApp channel
 *   (`channels.meta_ad_account_id`).
 */
export const upsertMetaAdsCredentialInSupabase = async (
	admin: SupabaseClient<Database>,
	input: MetaAdsCredentialInput,
): Promise<MetaAdsCredentialResult> => {
	const adAccountId = input.metaAdAccountId.trim();
	if (!AD_ACCOUNT_PATTERN.test(adAccountId)) {
		throw new Error("invalid_ad_account_id");
	}

	const adsToken = input.adsToken?.trim();
	const reuse = Boolean(input.reuseWhatsappToken);

	if (adsToken && reuse) {
		throw new Error("ambiguous_token_source");
	}

	// 1. Store the dedicated ads token (if supplied).
	if (adsToken) {
		await storeWorkspaceSecret({
			workspaceId: input.workspaceId,
			actorUserId: input.actorUserId,
			kind: "meta-ads-token",
			secret: adsToken,
		});
	}

	// 2. Resolve which token to validate with.
	let tokenSource: MetaAdsCredentialResult["tokenSource"] = "none";
	let token: string | undefined;
	if (reuse) {
		token = await readWorkspaceSecret({
			workspaceId: input.workspaceId,
			kind: "meta-access-token",
			allowMissing: true,
		});
		tokenSource = token ? "meta-access-token" : "none";
	} else {
		token = await readWorkspaceSecret({
			workspaceId: input.workspaceId,
			kind: "meta-ads-token",
			allowMissing: true,
		});
		tokenSource = token ? "meta-ads-token" : "none";
	}

	// 3. Persist the ad-account id on the primary WhatsApp channel.
	const channelLookup = await admin
		.from("channels")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("provider", "meta_whatsapp_cloud")
		.order("is_active", { ascending: false })
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (channelLookup.error) {
		throw new Error(`resolve channel: ${channelLookup.error.message}`);
	}
	const channelId = channelLookup.data?.id as string | undefined;
	if (channelId) {
		// biome-ignore lint/suspicious/noExplicitAny: meta_ad_account_id not yet in generated types (added by this migration).
		const update = await (admin as any)
			.from("channels")
			.update({ meta_ad_account_id: adAccountId })
			.eq("id", channelId)
			.eq("workspace_id", input.workspaceId);
		if (update.error) {
			throw new Error(`store ad account: ${update.error.message}`);
		}
	}

	// 4. Validate against the Graph API (only when we have a token).
	let validationStatus: MetaAdsCredentialResult["validationStatus"] = "unknown";
	let errorCode: string | undefined;
	if (token) {
		const result = await validateAdAccount(adAccountId, token);
		validationStatus = result.status;
		errorCode = result.errorCode;
		// Only record validation metadata on the dedicated kind we own.
		if (tokenSource === "meta-ads-token") {
			await updateWorkspaceSecretValidation({
				workspaceId: input.workspaceId,
				kind: "meta-ads-token",
				validationStatus: result.status,
				lastErrorCode: result.errorCode,
				validationDetails: {
					endpoint: `${GRAPH_BASE}/${META_API_VERSION_DEFAULT}/<ad_account>/campaigns`,
					response_code: result.responseCode,
					error_type: result.errorType,
				},
			});
		}
	} else {
		validationStatus = "unknown";
		errorCode = "missing_token";
	}

	// 5. Resolve the masked hint from the binding (never the token).
	let maskedHint: string | null = null;
	if (tokenSource === "meta-ads-token") {
		const bindings = await listWorkspaceSecretBindings(input.workspaceId);
		const binding = bindings.find((b) => b.kind === "meta-ads-token");
		maskedHint = binding?.maskedHint ?? (adsToken ? maskHint(adsToken) : null);
	} else if (tokenSource === "meta-access-token") {
		const bindings = await listWorkspaceSecretBindings(input.workspaceId);
		const binding = bindings.find((b) => b.kind === "meta-access-token");
		maskedHint = binding?.maskedHint ?? null;
	}

	return {
		ok: validationStatus !== "invalid",
		maskedHint,
		tokenSource,
		adAccountId,
		validationStatus,
		errorCode,
	};
};

/**
 * The saved Marketing API credential state for the settings panel (no Meta
 * call): the ad-account id from the first WhatsApp channel that has one (the
 * same channel the campaign reader uses), and the masked hint + last
 * validation of the dedicated 'meta-ads-token'. Without a dedicated token,
 * a saved ad account with a stored WhatsApp token means "reuse".
 */
export const readMetaAdsCredentialStateInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<MetaAdsCredentialState> => {
	// biome-ignore lint/suspicious/noExplicitAny: meta_ad_account_id lags generated types (added by BORD-849 migration).
	const lookup = await (admin as any)
		.from("channels")
		.select("id, meta_ad_account_id")
		.eq("workspace_id", workspaceId)
		.eq("provider", "meta_whatsapp_cloud")
		.not("meta_ad_account_id", "is", null)
		.order("is_active", { ascending: false })
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (lookup.error) {
		throw new Error(`read ad account: ${lookup.error.message}`);
	}
	const rawAdAccountId = (
		lookup.data?.meta_ad_account_id as string | null | undefined
	)?.trim();
	const adAccountId =
		rawAdAccountId && AD_ACCOUNT_PATTERN.test(rawAdAccountId)
			? rawAdAccountId
			: null;

	const bindings = await listWorkspaceSecretBindings(workspaceId);
	const adsBinding = bindings.find((b) => b.kind === "meta-ads-token");
	if (adsBinding) {
		return {
			adAccountId,
			maskedHint: adsBinding.maskedHint ?? null,
			tokenSource: "meta-ads-token",
			validationStatus: adsBinding.validationStatus ?? "unknown",
		};
	}
	const whatsappBinding = bindings.find((b) => b.kind === "meta-access-token");
	if (adAccountId && whatsappBinding) {
		return {
			adAccountId,
			maskedHint: whatsappBinding.maskedHint ?? null,
			tokenSource: "meta-access-token",
			validationStatus: null,
		};
	}
	return {
		adAccountId,
		maskedHint: null,
		tokenSource: "none",
		validationStatus: null,
	};
};
