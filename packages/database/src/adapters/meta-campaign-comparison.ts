/**
 * BORD-851: Meta campaign comparison.
 *
 * Lists campaigns directly from the workspace's Meta ad account (via the
 * Marketing API) and LEFT-joins them against our enriched
 * `conversation_attributions` so the /insights "Meta ads" tab can show, per
 * Meta campaign, the aggregate conversations / leads / replies alongside the
 * campaign name + objective.
 *
 * SECURITY: the ads token is ONLY ever sent to Meta via the Authorization
 * header — never in the URL, never logged. Graph error bodies are sliced to
 * ~1000 chars before being surfaced. Graph failures are FAIL-OPEN: we never
 * throw, we degrade to the DB-derived campaigns and set an `error` string so
 * the UI can still render what we know.
 */

import { META_API_VERSION_DEFAULT } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database } from "../../types";
import { readWorkspaceSecret } from "../vault-store";

const GRAPH_BASE = "https://graph.facebook.com";
const DEFAULT_CAMPAIGN_LIMIT = 200;
const DEFAULT_SINCE_DAYS = 30;

// ── Result shapes (stable contract for /insights UI + API) ───

export interface MetaAdAccountCampaign {
	readonly id: string;
	readonly name: string | null;
	readonly objective: string | null;
	readonly status: string | null;
}

export interface ListMetaCampaignsResult {
	readonly campaigns: readonly MetaAdAccountCampaign[];
	/**
	 * true when the workspace has BOTH an ad-account id and a usable ads token.
	 * When false the UI should show a "link Marketing API" hint rather than an
	 * error or an empty table.
	 */
	readonly configured: boolean;
	readonly error?: string;
}

export interface MetaCampaignComparisonRow {
	readonly campaignId: string;
	readonly campaignName: string;
	readonly objective: string | null;
	readonly status: string | null;
	readonly conversations: number;
	readonly leads: number;
	readonly replies: number;
	readonly inAdAccount: boolean;
	readonly hasConversations: boolean;
}

export interface MetaCampaignComparisonResult {
	readonly rows: readonly MetaCampaignComparisonRow[];
	readonly configured: boolean;
	readonly error?: string;
}

export interface MetaCampaignComparisonQueryOptions {
	readonly channelId?: string;
	readonly fromIso?: string;
	readonly toIso?: string;
	readonly sinceDays?: number;
}

// ── Internal helpers ─────────────────────────────────────────────

const daysAgoIso = (days: number): string =>
	new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

interface MetaErrorBody {
	readonly error?: {
		readonly code?: number;
		readonly type?: string;
		readonly message?: string;
	};
}

const tryParseMetaError = (body: string): MetaErrorBody | null => {
	if (!body) return null;
	try {
		return JSON.parse(body) as MetaErrorBody;
	} catch {
		return null;
	}
};

interface MetaCampaignListResponse {
	readonly data?: ReadonlyArray<{
		readonly id?: string;
		readonly name?: string;
		readonly objective?: string;
		readonly status?: string;
		readonly effective_status?: string;
	}>;
}

/**
 * Resolve the workspace ads token, mirroring meta-ads-credentials.ts: prefer
 * the dedicated 'meta-ads-token', fall back to the workspace
 * 'meta-access-token'. Outside production a process-env Meta token is allowed
 * as a dev/staging fallback (same posture as the enrichment adapter).
 */
const resolveAdsToken = async (
	workspaceId: string,
): Promise<{
	token?: string;
	source: "meta-ads-token" | "meta-access-token" | "none";
}> => {
	const env = keys();
	const fallbackValue =
		process.env.NODE_ENV === "production"
			? undefined
			: env.WHATSAPP_META_ACCESS_TOKEN;

	const adsToken = await readWorkspaceSecret({
		workspaceId,
		kind: "meta-ads-token",
		allowMissing: true,
	});
	if (adsToken?.trim()) {
		return { token: adsToken.trim(), source: "meta-ads-token" };
	}

	const whatsappToken = await readWorkspaceSecret({
		workspaceId,
		kind: "meta-access-token",
		allowMissing: true,
		fallbackValue,
	});
	if (whatsappToken?.trim()) {
		return { token: whatsappToken.trim(), source: "meta-access-token" };
	}

	return { source: "none" };
};

/**
 * Read the ad-account id for a workspace: pick the first channel that has a
 * non-null `meta_ad_account_id`. Returns null when none is configured.
 */
const resolveAdAccountId = async (
	// biome-ignore lint/suspicious/noExplicitAny: meta_ad_account_id lags generated types (added by BORD-849 migration).
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
): Promise<string | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: select on evolving schema.
	const result = await (admin as any)
		.from("channels")
		.select("id, meta_ad_account_id")
		.eq("workspace_id", workspaceId)
		.not("meta_ad_account_id", "is", null)
		.order("is_active", { ascending: false })
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (result.error) {
		console.warn(
			`[meta-campaign-comparison] resolveAdAccountId failed: ${result.error.message}`,
		);
		return null;
	}
	const id = result.data?.meta_ad_account_id as string | null | undefined;
	return id?.trim() ? id.trim() : null;
};

// ── Public: list ad-account campaigns ────────────────────────────

/**
 * List campaigns from the workspace's Meta ad account via the Marketing API.
 *
 * Fail-open: returns `{ campaigns: [], configured }` and an optional `error`
 * string. `configured` is false when there is no ad-account id OR no token, so
 * the UI can show a "link Marketing API" hint instead of an error.
 */
export async function listMetaCampaignsForWorkspace(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new tables/columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	opts?: { limit?: number },
): Promise<ListMetaCampaignsResult> {
	const limit = Math.max(
		1,
		Math.min(opts?.limit ?? DEFAULT_CAMPAIGN_LIMIT, 500),
	);

	let adAccountId: string | null = null;
	try {
		adAccountId = await resolveAdAccountId(admin, workspaceId);
	} catch (err) {
		console.warn(
			`[meta-campaign-comparison] ad account lookup crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	if (!adAccountId) {
		return { campaigns: [], configured: false };
	}

	let token: string | undefined;
	try {
		token = (await resolveAdsToken(workspaceId)).token;
	} catch (err) {
		console.warn(
			`[meta-campaign-comparison] token resolve crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	if (!token) {
		return { campaigns: [], configured: false };
	}

	// SECURITY: token in the Authorization header ONLY — never in the URL.
	const fields = "id,name,objective,status,effective_status";
	const url = `${GRAPH_BASE}/${META_API_VERSION_DEFAULT}/${encodeURIComponent(
		adAccountId,
	)}/campaigns?fields=${encodeURIComponent(fields)}&limit=${limit}`;

	let response: Response;
	try {
		response = await fetch(url, {
			cache: "no-store",
			headers: { Authorization: `Bearer ${token}` },
		});
	} catch (err) {
		return {
			campaigns: [],
			configured: true,
			error: `meta_campaigns_network_error:${err instanceof Error ? err.message.slice(0, 200) : "unknown"}`,
		};
	}

	const text = await response.text();
	if (!response.ok) {
		const parsed = tryParseMetaError(text.slice(0, 1000));
		const code = parsed?.error?.code;
		return {
			campaigns: [],
			configured: true,
			error:
				typeof code === "number"
					? `meta_graph_${code}`
					: `meta_campaigns_failed_${response.status}`,
		};
	}

	let body: MetaCampaignListResponse;
	try {
		body = JSON.parse(text) as MetaCampaignListResponse;
	} catch {
		return {
			campaigns: [],
			configured: true,
			error: "meta_campaigns_parse_error",
		};
	}

	const campaigns: MetaAdAccountCampaign[] = [];
	for (const c of body.data ?? []) {
		if (!c?.id) continue;
		campaigns.push({
			id: c.id,
			name: c.name ?? null,
			objective: c.objective ?? null,
			// Prefer effective_status (live state) over the configured status.
			status: c.effective_status ?? c.status ?? null,
		});
	}

	return { campaigns, configured: true };
}

// ── DB aggregation ───────────────────────────────────────────────

interface AttributionRow {
	readonly conversation_id: string | null;
	readonly meta_campaign_id: string | null;
	readonly meta_campaign_name: string | null;
	readonly source_id: string | null;
}

interface CampaignAggregate {
	name: string | null;
	conversationIds: Set<string>;
	/** distinct attributed inbound conversations (== leads). */
	leadConversationIds: Set<string>;
	/** conversations that have at least one operator/outbound reply. */
	replyConversationIds: Set<string>;
}

/**
 * Aggregate enriched attributions in the window, grouped by meta_campaign_id
 * (fallback source_id). Returns a map keyed by campaign id.
 *
 * channel filter note (v1): `conversation_attributions` has no channel_id, so
 * channel scoping would require a join to `conversations`. To keep this cheap
 * we look up the conversation ids for the channel ONLY when a channelId is
 * supplied; otherwise the channel filter is not applied. Best-effort.
 */
async function aggregateDbCampaigns(
	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions lags generated types.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	opts?: MetaCampaignComparisonQueryOptions,
): Promise<Map<string, CampaignAggregate>> {
	const out = new Map<string, CampaignAggregate>();
	const sinceIso =
		opts?.fromIso ?? daysAgoIso(opts?.sinceDays ?? DEFAULT_SINCE_DAYS);

	// Optional, best-effort channel scoping: resolve the set of conversation
	// ids belonging to the channel in the window. If this fails we skip the
	// filter rather than failing the whole comparison.
	let channelConversationIds: Set<string> | null = null;
	if (opts?.channelId) {
		try {
			// biome-ignore lint/suspicious/noExplicitAny: select on evolving schema.
			let convQuery = (admin as any)
				.from("conversations")
				.select("id")
				.eq("workspace_id", workspaceId)
				.eq("channel_id", opts.channelId)
				.gte("created_at", sinceIso);
			if (opts.toIso) convQuery = convQuery.lte("created_at", opts.toIso);
			const convResult = await convQuery.limit(100000);
			if (!convResult.error) {
				channelConversationIds = new Set<string>();
				for (const row of (convResult.data ?? []) as Array<{ id: string }>) {
					if (row.id) channelConversationIds.add(row.id);
				}
			}
		} catch (err) {
			console.warn(
				`[meta-campaign-comparison] channel scope lookup crashed: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions lags generated types.
	let attrQuery = (admin as any)
		.from("conversation_attributions")
		.select("conversation_id, meta_campaign_id, meta_campaign_name, source_id")
		.eq("workspace_id", workspaceId)
		.gte("first_seen_at", sinceIso);
	if (opts?.toIso) attrQuery = attrQuery.lte("first_seen_at", opts.toIso);
	const attrResult = await attrQuery.limit(100000);
	if (attrResult.error) {
		console.warn(
			`[meta-campaign-comparison] attribution read failed: ${attrResult.error.message}`,
		);
		return out;
	}

	const rows = (attrResult.data ?? []) as AttributionRow[];

	// Build the candidate conversation id set so we can query their messages in
	// one shot to compute replies.
	const filtered = rows.filter((r) => {
		if (!r.conversation_id) return false;
		if (
			channelConversationIds &&
			!channelConversationIds.has(r.conversation_id)
		) {
			return false;
		}
		return true;
	});

	const conversationIds = Array.from(
		new Set(
			filtered
				.map((r) => r.conversation_id)
				.filter((id): id is string => Boolean(id)),
		),
	);

	// Which conversations have an operator/outbound reply? Best-effort.
	const repliedConversationIds = await loadConversationsWithOutboundReply(
		admin,
		workspaceId,
		conversationIds,
	);

	for (const row of filtered) {
		const conversationId = row.conversation_id as string;
		const key = row.meta_campaign_id ?? row.source_id ?? "unknown";
		let agg = out.get(key);
		if (!agg) {
			agg = {
				name: row.meta_campaign_name ?? null,
				conversationIds: new Set(),
				leadConversationIds: new Set(),
				replyConversationIds: new Set(),
			};
			out.set(key, agg);
		}
		if (!agg.name && row.meta_campaign_name) agg.name = row.meta_campaign_name;
		agg.conversationIds.add(conversationId);
		// An attributed inbound conversation IS a lead.
		agg.leadConversationIds.add(conversationId);
		if (repliedConversationIds.has(conversationId)) {
			agg.replyConversationIds.add(conversationId);
		}
	}

	return out;
}

/**
 * Return the subset of the given conversation ids that have at least one
 * outbound message (operator/agent reply). Best-effort — returns an empty set
 * on error so replies just read as 0 rather than failing the comparison.
 */
async function loadConversationsWithOutboundReply(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	conversationIds: string[],
): Promise<Set<string>> {
	const out = new Set<string>();
	if (conversationIds.length === 0) return out;
	// BORD-851 review fix (#2 PostgREST URL length): chunk the `.in()` so a
	// workspace with many attributed conversations can't serialize an over-long
	// GET URL (a known Switchbord pitfall that 400/414/500s at the PostgREST proxy).
	const IN_CHUNK = 150;
	try {
		for (let i = 0; i < conversationIds.length; i += IN_CHUNK) {
			const chunk = conversationIds.slice(i, i + IN_CHUNK);
			// biome-ignore lint/suspicious/noExplicitAny: select on evolving schema.
			const result = await (admin as any)
				.from("messages")
				.select("conversation_id, direction")
				.eq("workspace_id", workspaceId)
				.eq("direction", "outbound")
				.in("conversation_id", chunk)
				.limit(100000);
			if (result.error) {
				console.warn(
					`[meta-campaign-comparison] reply lookup chunk failed: ${result.error.message}`,
				);
				continue;
			}
			for (const row of (result.data ?? []) as Array<{
				conversation_id: string | null;
			}>) {
				if (row.conversation_id) out.add(row.conversation_id);
			}
		}
	} catch (err) {
		console.warn(
			`[meta-campaign-comparison] reply lookup crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	return out;
}

// ── Public: joined comparison ────────────────────────────────────

/**
 * The joined Meta campaign comparison.
 *
 * Produces one row per Meta campaign present EITHER in the ad-account list OR
 * in our attribution data (LEFT-join both ways). Fail-open: if the Graph call
 * fails, rows still include the DB-derived campaigns and `error` is set.
 *
 * Sorted by conversations desc.
 */
export async function getMetaCampaignComparison(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new tables/columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	opts?: MetaCampaignComparisonQueryOptions,
): Promise<MetaCampaignComparisonResult> {
	let adAccount: ListMetaCampaignsResult = { campaigns: [], configured: false };
	let dbCampaigns = new Map<string, CampaignAggregate>();

	try {
		[adAccount, dbCampaigns] = await Promise.all([
			listMetaCampaignsForWorkspace(admin, workspaceId, {
				limit: DEFAULT_CAMPAIGN_LIMIT,
			}),
			aggregateDbCampaigns(admin, workspaceId, opts),
		]);
	} catch (err) {
		console.warn(
			`[meta-campaign-comparison] getMetaCampaignComparison crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return {
			rows: [],
			configured: false,
			error: "meta_campaign_comparison_failed",
		};
	}

	const adAccountById = new Map<string, MetaAdAccountCampaign>();
	for (const c of adAccount.campaigns) adAccountById.set(c.id, c);

	// Union of campaign ids from both sources.
	const allIds = new Set<string>([
		...adAccountById.keys(),
		...dbCampaigns.keys(),
	]);

	const rows: MetaCampaignComparisonRow[] = [];
	for (const id of allIds) {
		const fromAccount = adAccountById.get(id);
		const fromDb = dbCampaigns.get(id);
		const conversations = fromDb?.conversationIds.size ?? 0;
		const leads = fromDb?.leadConversationIds.size ?? 0;
		const replies = fromDb?.replyConversationIds.size ?? 0;
		const name = fromAccount?.name ?? fromDb?.name ?? id;
		rows.push({
			campaignId: id,
			campaignName: name,
			objective: fromAccount?.objective ?? null,
			status: fromAccount?.status ?? null,
			conversations,
			leads,
			replies,
			inAdAccount: Boolean(fromAccount),
			hasConversations: conversations > 0,
		});
	}

	rows.sort((a, b) => b.conversations - a.conversations);

	return {
		rows,
		configured: adAccount.configured,
		error: adAccount.error,
	};
}
