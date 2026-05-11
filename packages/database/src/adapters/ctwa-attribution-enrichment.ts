import { META_API_VERSION_DEFAULT } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database } from "../../types";
import { readWorkspaceSecret } from "../vault-store";

/**
 * BORD-405 — Click-to-WhatsApp attribution enrichment.
 *
 * On every CTWA inbound, the webhook adapter writes a row to
 * `conversation_attributions` with `enrichment_status='pending'`. This adapter
 * resolves the Meta Ads metadata (ad name, adset name+id, campaign name+id,
 * creative id+name) by hitting the Graph API with the workspace
 * `meta-access-token`, then writes the result back so the operator info card
 * in the chat pane can render it.
 *
 * The adapter never throws on transient Graph errors — it sets
 * `enrichment_status='failed'` (with the error text in `last_error_message`)
 * so the worker doesn't endlessly retry while the operator can see why the
 * card stayed unenriched.
 *
 * It deliberately uses a plain object cast for `conversation_attributions`
 * because the generated Supabase types still lag the migration that added
 * the table.
 */

const GRAPH_BASE = "https://graph.facebook.com";

const AD_FIELDS =
	"id,name,adset_id,campaign_id,creative{id,name},status,effective_status";
const ADSET_FIELDS = "id,name,campaign_id,daily_budget,start_time,end_time";
const CAMPAIGN_FIELDS =
	"id,name,objective,buying_type,start_time,stop_time,status,effective_status";

interface AttributionRow {
	readonly id: string;
	readonly workspace_id: string;
	readonly conversation_id: string;
	readonly source_id: string | null;
	readonly source_type: string | null;
	readonly enrichment_status: string | null;
}

interface EnrichmentResult {
	readonly attributionId: string;
	readonly enrichmentStatus: "enriched" | "failed" | "unavailable" | "skipped";
	readonly summary: string;
}

interface MetaAdResponse {
	readonly id?: string;
	readonly name?: string;
	readonly adset_id?: string;
	readonly campaign_id?: string;
	readonly creative?: { id?: string; name?: string };
	readonly effective_status?: string;
}

interface MetaAdsetResponse {
	readonly id?: string;
	readonly name?: string;
	readonly campaign_id?: string;
}

interface MetaCampaignResponse {
	readonly id?: string;
	readonly name?: string;
	readonly objective?: string;
	readonly buying_type?: string;
}

const fetchGraph = async <T>(
	path: string,
	fields: string,
	accessToken: string,
): Promise<
	{ ok: true; data: T } | { ok: false; status: number; body: string }
> => {
	const url = `${GRAPH_BASE}/${META_API_VERSION_DEFAULT}/${path}?fields=${encodeURIComponent(
		fields,
	)}&access_token=${encodeURIComponent(accessToken)}`;
	let response: Response;
	try {
		response = await fetch(url);
	} catch (error) {
		return {
			ok: false,
			status: 0,
			body: error instanceof Error ? error.message : String(error),
		};
	}
	const text = await response.text();
	if (!response.ok) {
		return { ok: false, status: response.status, body: text.slice(0, 1000) };
	}
	try {
		return { ok: true, data: JSON.parse(text) as T };
	} catch {
		return { ok: false, status: response.status, body: text.slice(0, 1000) };
	}
};

/**
 * Enrich a single attribution row by calling the Meta Graph API.
 * Returns a summary suitable for the worker job log line.
 */
export const enrichCtwaAttributionInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly attributionId: string;
		readonly workspaceId: string;
	},
): Promise<EnrichmentResult> => {
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const fetchResult = await (admin as any)
		.from("conversation_attributions")
		.select(
			"id,workspace_id,conversation_id,source_id,source_type,enrichment_status",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.attributionId)
		.maybeSingle();
	if (fetchResult.error) {
		throw new Error(`load attribution: ${fetchResult.error.message}`);
	}
	const row = fetchResult.data as AttributionRow | null;
	if (!row) {
		return {
			attributionId: input.attributionId,
			enrichmentStatus: "skipped",
			summary: `attribution ${input.attributionId} not found`,
		};
	}
	if (row.source_type !== "ad" || !row.source_id) {
		return {
			attributionId: row.id,
			enrichmentStatus: "skipped",
			summary: `attribution ${row.id} has no resolvable ad source (${row.source_type ?? "null"} / ${row.source_id ?? "null"})`,
		};
	}

	const env = keys();
	const accessToken = await readWorkspaceSecret({
		workspaceId: row.workspace_id,
		kind: "meta-access-token",
		fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN,
	});
	if (!accessToken?.trim()) {
		await persistFailure(admin, row.id, "missing_meta_access_token");
		return {
			attributionId: row.id,
			enrichmentStatus: "failed",
			summary: `no meta access token for workspace ${row.workspace_id}`,
		};
	}

	const adResult = await fetchGraph<MetaAdResponse>(
		row.source_id,
		AD_FIELDS,
		accessToken.trim(),
	);
	if (!adResult.ok) {
		const errorText = `graph_${adResult.status}:${adResult.body.slice(0, 200)}`;
		// 100 = invalid id (deleted or wrong type), 803 = unsupported request,
		// 190 = invalid token. Mark as `unavailable` only when the ad really
		// doesn't exist; everything else stays `failed` so we can re-queue.
		const stillResolvable =
			adResult.status >= 500 ||
			(adResult.status >= 400 &&
				adResult.status !== 404 &&
				!adResult.body.includes('"code":100'));
		await persistFailure(
			admin,
			row.id,
			stillResolvable ? errorText : "ad_not_resolvable",
			stillResolvable ? "failed" : "unavailable",
		);
		return {
			attributionId: row.id,
			enrichmentStatus: stillResolvable ? "failed" : "unavailable",
			summary: `ad ${row.source_id}: ${errorText}`,
		};
	}

	const ad = adResult.data;
	let adset: MetaAdsetResponse | null = null;
	let campaign: MetaCampaignResponse | null = null;

	if (ad.adset_id) {
		const adsetResult = await fetchGraph<MetaAdsetResponse>(
			ad.adset_id,
			ADSET_FIELDS,
			accessToken.trim(),
		);
		if (adsetResult.ok) adset = adsetResult.data;
	}
	const campaignId = ad.campaign_id ?? adset?.campaign_id ?? null;
	if (campaignId) {
		const campaignResult = await fetchGraph<MetaCampaignResponse>(
			campaignId,
			CAMPAIGN_FIELDS,
			accessToken.trim(),
		);
		if (campaignResult.ok) campaign = campaignResult.data;
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const updateResult = await (admin as any)
		.from("conversation_attributions")
		.update({
			meta_ad_id: ad.id ?? row.source_id,
			meta_ad_name: ad.name ?? null,
			meta_adset_id: ad.adset_id ?? adset?.id ?? null,
			meta_adset_name: adset?.name ?? null,
			meta_campaign_id: campaignId,
			meta_campaign_name: campaign?.name ?? null,
			creative_id: ad.creative?.id ?? null,
			creative_name: ad.creative?.name ?? null,
			enrichment_status: "enriched",
			enrichment_attempted_at: new Date().toISOString(),
			enrichment_error: null,
			updated_at: new Date().toISOString(),
		})
		.eq("workspace_id", row.workspace_id)
		.eq("id", row.id);
	if (updateResult.error) {
		throw new Error(`update attribution: ${updateResult.error.message}`);
	}

	return {
		attributionId: row.id,
		enrichmentStatus: "enriched",
		summary: `enriched ad=${ad.id ?? "?"} adset=${ad.adset_id ?? "?"} campaign=${campaignId ?? "?"}`,
	};
};

const persistFailure = async (
	admin: SupabaseClient<Database>,
	attributionId: string,
	error: string,
	status: "failed" | "unavailable" = "failed",
) => {
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const result = await (admin as any)
		.from("conversation_attributions")
		.update({
			enrichment_status: status,
			enrichment_attempted_at: new Date().toISOString(),
			enrichment_error: error.slice(0, 500),
			updated_at: new Date().toISOString(),
		})
		.eq("id", attributionId);
	if (result.error) {
		console.warn(
			`[ctwa-attribution] persistFailure ${attributionId}: ${result.error.message}`,
		);
	}
};

/**
 * Find the active CTWA attribution row for a conversation, used by the
 * refresh-from-Graph endpoint to pick a fresh enrichment target.
 */
export const findCtwaAttributionForConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
	},
): Promise<{
	readonly id: string;
	readonly sourceId: string | null;
} | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions generated types lag migration.
	const result = await (admin as any)
		.from("conversation_attributions")
		.select("id, source_id")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("source_type", "ad")
		.order("first_seen_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`find ctwa attribution: ${result.error.message ?? "unknown"}`,
		);
	}
	const row = result.data as { id: string; source_id: string | null } | null;
	if (!row) return null;
	return { id: row.id, sourceId: row.source_id };
};

/**
 * Queue an enrichment job for a freshly recorded attribution. Idempotent via
 * the dedupe key.
 */
export const queueCtwaAttributionEnrichmentJob = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly attributionId: string;
		readonly conversationId: string;
		readonly sourceId: string | null;
		readonly reason?: string;
	},
): Promise<void> => {
	const dedupeKey = `ctwa.attribution.enrich:${input.attributionId}`;
	const result = await admin
		.from("outbox_jobs")
		.upsert(
			{
				workspace_id: input.workspaceId,
				job_type: "ctwa.attribution.enrich",
				status: "pending",
				priority: 20,
				scheduled_at: new Date().toISOString(),
				attempt_count: 0,
				max_attempts: 10,
				dedupe_key: dedupeKey,
				payload: {
					attributionId: input.attributionId,
					workspaceId: input.workspaceId,
					conversationId: input.conversationId,
					sourceId: input.sourceId,
					reason: input.reason ?? "ctwa-inbound",
				},
			},
			{ onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true },
		)
		.select("id");
	if (result.error) {
		console.warn(
			`[ctwa-attribution] queueCtwaAttributionEnrichmentJob ${input.attributionId}: ${result.error.message}`,
		);
	}
};
