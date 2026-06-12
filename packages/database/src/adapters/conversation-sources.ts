/**
 * BORD-850: Conversation Sources helpers.
 *
 * Classifies started conversations by FIRST-TOUCH source for the /insights
 * "Sources" view. Workspace-scoped, fail-open (return [] on error) like the
 * observability rollup helpers.
 *
 * Classification rule (LOCKED — first-touch wins, never double-count):
 *   1. conversation has a conversation_attributions row -> "meta_ad"
 *   2. else conversation.campaign_id is not null         -> "campaign"
 *   3. else                                              -> "organic"
 *
 * These complement the CTWA attribution + observability adapters; they
 * intentionally read the relational `conversations` / `conversation_attributions`
 * / `campaigns` tables rather than the message JSONB payloads.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

// ─── Result shapes (stable contract for /insights UI + API) ───

export type ConversationSource = "organic" | "campaign" | "meta_ad";

export interface ConversationSourcesDayRow {
	readonly date: string;
	readonly organic: number;
	readonly campaign: number;
	readonly meta_ad: number;
}

export interface ConversationSourceBreakdownRow {
	readonly id: string;
	readonly name: string;
	readonly total: number;
	readonly byDay: { readonly date: string; readonly count: number }[];
}

/**
 * Optional channel + explicit date-window filters, mirroring
 * `InsightsQueryOptions` in observability.ts. `sinceDays` defaults to 30 when
 * no explicit window is supplied.
 */
export interface ConversationSourcesQueryOptions {
	readonly channelId?: string;
	readonly fromIso?: string;
	readonly toIso?: string;
	readonly sinceDays?: number;
}

const DEFAULT_SINCE_DAYS = 30;
const MAX_GROUPS = 50;

const daysAgoIso = (days: number): string =>
	new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

const resolveSinceIso = (opts?: ConversationSourcesQueryOptions): string =>
	opts?.fromIso ?? daysAgoIso(opts?.sinceDays ?? DEFAULT_SINCE_DAYS);

const toDateKey = (iso: string): string => iso.slice(0, 10);

interface ConversationRow {
	id: string;
	channel_id: string | null;
	campaign_id: string | null;
	created_at: string;
}

interface AttributionRow {
	conversation_id: string | null;
	first_seen_at: string | null;
	source_id: string | null;
	meta_campaign_id: string | null;
	meta_campaign_name: string | null;
	meta_ad_id: string | null;
	meta_ad_name: string | null;
}

/**
 * Load conversations in the window (optionally filtered by channel) and the
 * set of conversation_ids that have a Meta-ad attribution row. Shared by both
 * exported helpers so the classification rule lives in exactly one place.
 */
async function loadWindow(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new tables/columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	opts?: ConversationSourcesQueryOptions,
	includeAttributionMeta = false,
): Promise<{
	conversations: ConversationRow[];
	attributedIds: Set<string>;
	attributions: AttributionRow[];
}> {
	const sinceIso = resolveSinceIso(opts);

	// biome-ignore lint/suspicious/noExplicitAny: select on evolving schema.
	let convQuery = (admin as any)
		.from("conversations")
		.select("id, channel_id, campaign_id, created_at")
		.eq("workspace_id", workspaceId)
		.gte("created_at", sinceIso);
	if (opts?.channelId) convQuery = convQuery.eq("channel_id", opts.channelId);
	if (opts?.toIso) convQuery = convQuery.lte("created_at", opts.toIso);
	// NOTE: capped at 100k rows. A workspace exceeding this in one window would
	// see silently truncated counts; acceptable for v1 (matches the observability
	// helpers). Revisit with keyset pagination if any tenant approaches the cap.
	const convResult = await convQuery.limit(100000);
	if (convResult.error) {
		console.warn(
			`[conversation-sources] loadWindow conversations failed: ${convResult.error.message}`,
		);
		return { conversations: [], attributedIds: new Set(), attributions: [] };
	}

	const conversations = (convResult.data ?? []) as ConversationRow[];
	const conversationIds = conversations
		.map((c) => c.id)
		.filter((id): id is string => Boolean(id));

	// BORD-850 review fix (#1 date-skew): classification must be driven by whether
	// THIS conversation has an attribution row, NOT by whether an attribution's
	// `first_seen_at` falls in the same window as the conversation's `created_at`.
	// Filtering attributions on their own `first_seen_at` window independently
	// dropped valid meta_ad rows when enrichment landed late or clocks skewed,
	// silently misclassifying CTWA conversations as campaign/organic. We instead
	// look up attributions scoped to the loaded conversation ids.
	//
	// BORD-850 review fix (#2 PostgREST URL length): chunk the `.in()` so a window
	// with many attributed conversations can't serialize an over-long GET URL.
	const attrSelect = includeAttributionMeta
		? "conversation_id, first_seen_at, source_id, meta_campaign_id, meta_campaign_name, meta_ad_id, meta_ad_name"
		: "conversation_id, first_seen_at";
	const attributions: AttributionRow[] = [];
	const IN_CHUNK = 150;
	for (let i = 0; i < conversationIds.length; i += IN_CHUNK) {
		const chunk = conversationIds.slice(i, i + IN_CHUNK);
		// biome-ignore lint/suspicious/noExplicitAny: conversation_attributions lags generated types.
		const attrResult = await (admin as any)
			.from("conversation_attributions")
			.select(attrSelect)
			.eq("workspace_id", workspaceId)
			.in("conversation_id", chunk)
			.limit(100000);
		// Attribution read is best-effort: if a chunk fails we degrade gracefully
		// (classify those as campaign/organic) rather than failing the whole view.
		if (attrResult.error) {
			console.warn(
				`[conversation-sources] loadWindow attributions chunk failed: ${attrResult.error.message}`,
			);
			continue;
		}
		for (const row of (attrResult.data ?? []) as AttributionRow[]) {
			attributions.push(row);
		}
	}

	const attributedIds = new Set<string>();
	for (const row of attributions) {
		if (row.conversation_id) attributedIds.add(row.conversation_id);
	}

	return {
		conversations,
		attributedIds,
		attributions,
	};
}

const classify = (
	conv: ConversationRow,
	attributedIds: Set<string>,
): ConversationSource => {
	if (attributedIds.has(conv.id)) return "meta_ad";
	if (conv.campaign_id) return "campaign";
	return "organic";
};

/**
 * Daily stacked counts of started conversations by first-touch source.
 * Returns one row per day that has at least one conversation, sorted asc.
 */
export async function getConversationSourcesByDay(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new tables/columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	opts?: ConversationSourcesQueryOptions,
): Promise<ConversationSourcesDayRow[]> {
	try {
		const { conversations, attributedIds } = await loadWindow(
			admin,
			workspaceId,
			opts,
		);

		const byDay = new Map<
			string,
			{ organic: number; campaign: number; meta_ad: number }
		>();
		const ensure = (key: string) => {
			const e = byDay.get(key) ?? { organic: 0, campaign: 0, meta_ad: 0 };
			byDay.set(key, e);
			return e;
		};

		for (const conv of conversations) {
			if (!conv.created_at) continue;
			const day = toDateKey(conv.created_at);
			const bucket = ensure(day);
			bucket[classify(conv, attributedIds)] += 1;
		}

		return Array.from(byDay.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([date, v]) => ({ date, ...v }));
	} catch (err) {
		console.warn(
			`[conversation-sources] getConversationSourcesByDay crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return [];
	}
}

/**
 * Drill-down breakdown for a single source.
 *
 * - "campaign": groups conversations (campaign_id not null, NOT attributed) by
 *   campaign_id, joins the campaign name from `campaigns`.
 * - "meta_ad": groups attributed conversations by meta_campaign_id (fallback
 *   source_id), using meta_campaign_name / meta_ad_name for the label.
 *
 * Returns the top {@link MAX_GROUPS} groups by total, each with a per-day
 * series, sorted by total desc.
 */
export async function getConversationSourceBreakdown(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new tables/columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	source: "campaign" | "meta_ad",
	opts?: ConversationSourcesQueryOptions,
): Promise<ConversationSourceBreakdownRow[]> {
	try {
		const { conversations, attributedIds, attributions } = await loadWindow(
			admin,
			workspaceId,
			opts,
			true,
		);

		// group key -> { name, totals + per-day map }
		const groups = new Map<
			string,
			{ name: string; total: number; byDay: Map<string, number> }
		>();
		const ensureGroup = (key: string, name: string) => {
			const g = groups.get(key) ?? { name, total: 0, byDay: new Map() };
			// Prefer a non-empty name if a later row supplies one.
			if (name && (!g.name || g.name === key)) g.name = name;
			groups.set(key, g);
			return g;
		};
		const bump = (g: ReturnType<typeof ensureGroup>, day: string) => {
			g.total += 1;
			g.byDay.set(day, (g.byDay.get(day) ?? 0) + 1);
		};

		if (source === "campaign") {
			// Only conversations classified as "campaign": campaign_id present AND
			// not attributed (first-touch precedence).
			const campaignConvs = conversations.filter(
				(c) => !attributedIds.has(c.id) && c.campaign_id,
			);
			const campaignIds = Array.from(
				new Set(
					campaignConvs
						.map((c) => c.campaign_id)
						.filter((id): id is string => Boolean(id)),
				),
			);
			const nameById = await loadCampaignNames(admin, workspaceId, campaignIds);
			for (const conv of campaignConvs) {
				const key = conv.campaign_id as string;
				const g = ensureGroup(key, nameById.get(key) ?? key);
				bump(g, toDateKey(conv.created_at));
			}
		} else {
			// "meta_ad": classified conversations join their attribution rows.
			const attrByConv = new Map<string, AttributionRow>();
			for (const a of attributions) {
				if (a.conversation_id && !attrByConv.has(a.conversation_id))
					attrByConv.set(a.conversation_id, a);
			}
			const metaConvs = conversations.filter((c) => attributedIds.has(c.id));
			for (const conv of metaConvs) {
				const attr = attrByConv.get(conv.id);
				const key = attr?.meta_campaign_id ?? attr?.source_id ?? "unknown";
				const label =
					attr?.meta_campaign_name ??
					attr?.meta_ad_name ??
					attr?.meta_campaign_id ??
					attr?.source_id ??
					key;
				const g = ensureGroup(key, label ?? key);
				bump(g, toDateKey(conv.created_at));
			}
		}

		return Array.from(groups.entries())
			.map(([id, g]) => ({
				id,
				name: g.name,
				total: g.total,
				byDay: Array.from(g.byDay.entries())
					.sort(([a], [b]) => a.localeCompare(b))
					.map(([date, count]) => ({ date, count })),
			}))
			.sort((a, b) => b.total - a.total)
			.slice(0, MAX_GROUPS);
	} catch (err) {
		console.warn(
			`[conversation-sources] getConversationSourceBreakdown crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return [];
	}
}

/** Resolve campaign id -> name from the `campaigns` table (best-effort). */
async function loadCampaignNames(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	campaignIds: string[],
): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (campaignIds.length === 0) return out;
	try {
		// biome-ignore lint/suspicious/noExplicitAny: select on evolving schema.
		const { data, error } = await (admin as any)
			.from("campaigns")
			.select("id, name")
			.eq("workspace_id", workspaceId)
			.in("id", campaignIds)
			.limit(MAX_GROUPS * 4);
		if (error) {
			console.warn(
				`[conversation-sources] loadCampaignNames failed: ${error.message}`,
			);
			return out;
		}
		for (const row of (data ?? []) as Array<{
			id: string;
			name: string | null;
		}>) {
			if (row.id && row.name) out.set(row.id, row.name);
		}
	} catch (err) {
		console.warn(
			`[conversation-sources] loadCampaignNames crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	return out;
}
