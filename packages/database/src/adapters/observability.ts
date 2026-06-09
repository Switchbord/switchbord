/**
 * BORD-215 Phase 1: Observability rollup helpers.
 *
 * Workspace-scoped aggregations backing the /insights UI.
 *
 * These thin helpers wrap `llm_usage_events` / `messaging_events` reads with
 * the exact shapes the /insights page expects. They fail-open: on DB error
 * they return empty arrays/zeroed counters so a broken insight never breaks
 * page rendering.
 *
 * These complement (rather than replace) the richer BORD-222 insights query
 * layer in packages/database/src/insights/.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

// ─── Result shapes (stable contract for /insights UI) ───

export interface LlmSpendByModelRow {
	readonly model: string;
	readonly tokens: number;
	readonly cost: number;
}

export interface LlmSpendBySourceRow {
	readonly source: string;
	readonly tokens: number;
	readonly cost: number;
}

export interface MessagingFunnel {
	readonly sent: number;
	readonly delivered: number;
	readonly read: number;
	readonly failed: number;
	readonly received: number;
}

export interface MessagingTrendPoint {
	readonly date: string;
	readonly sent: number;
	readonly delivered: number;
	readonly received: number;
}

// ─── Helpers ───

/**
 * BORD-847: Optional channel + explicit date-window filters for the /insights
 * SSR controls. All fields optional → callers using the plain `sinceDays`
 * positional argument keep working unchanged.
 *
 * - `channelId`  : restrict to a single channel (tables that HAVE channel_id).
 * - `fromIso`/`toIso`: explicit ISO window; when provided they REPLACE the
 *   `daysAgoIso(sinceDays)` lower bound (and add an upper bound when `toIso`).
 */
export interface InsightsQueryOptions {
	readonly channelId?: string;
	readonly fromIso?: string;
	readonly toIso?: string;
}

const daysAgoIso = (days: number): string =>
	new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** Resolve the lower bound: explicit `fromIso` wins, else `daysAgoIso`. */
const resolveSinceIso = (
	sinceDays: number,
	opts?: InsightsQueryOptions,
): string => opts?.fromIso ?? daysAgoIso(sinceDays);

const toDateKey = (iso: string): string => iso.slice(0, 10);

// Phase-1 LLM events have cost_usd populated when pricing is known; older rows
// may have null. This helper treats null as "unknown → 0 for totals" so that
// aggregates remain additive. The UI also shows a separate row count so users
// can spot when cost is missing.
const coerceCost = (raw: unknown): number => {
	if (typeof raw === "number" && Number.isFinite(raw)) return raw;
	if (typeof raw === "string") {
		const n = Number.parseFloat(raw);
		return Number.isFinite(n) ? n : 0;
	}
	return 0;
};

// ─── LLM spend queries ───

/**
 * Sum tokens + cost grouped by model over the last `sinceDays` days.
 */
export async function getLlmSpendByModel(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	sinceDays: number,
	opts?: InsightsQueryOptions,
): Promise<LlmSpendByModelRow[]> {
	try {
		// NOTE (BORD-847): AI spend is workspace-scoped only. `llm_usage_events`
		// has no `channel_id` column, so `opts.channelId` is intentionally ignored
		// here — there is no reliable per-channel attribution for LLM usage. The
		// date window (fromIso/toIso) IS honoured.
		// biome-ignore lint/suspicious/noExplicitAny: select on evolving schema.
		let query = (admin as any)
			.from("llm_usage_events")
			.select("model, input_tokens, output_tokens, total_tokens, cost_usd")
			.eq("workspace_id", workspaceId)
			.gte("created_at", resolveSinceIso(sinceDays, opts));
		if (opts?.toIso) query = query.lte("created_at", opts.toIso);
		const { data, error } = await query.limit(50000);

		if (error) {
			console.warn(
				`[observability] getLlmSpendByModel failed: ${error.message}`,
			);
			return [];
		}

		const agg = new Map<string, { tokens: number; cost: number }>();
		for (const row of (data ?? []) as Array<{
			model: string;
			input_tokens: number | null;
			output_tokens: number | null;
			total_tokens: number | null;
			cost_usd: number | string | null;
		}>) {
			const tokens =
				row.total_tokens ?? (row.input_tokens ?? 0) + (row.output_tokens ?? 0);
			const entry = agg.get(row.model) ?? { tokens: 0, cost: 0 };
			entry.tokens += tokens;
			entry.cost += coerceCost(row.cost_usd);
			agg.set(row.model, entry);
		}

		return Array.from(agg.entries())
			.map(([model, v]) => ({
				model,
				tokens: v.tokens,
				cost: Math.round(v.cost * 1_000_000) / 1_000_000,
			}))
			.sort((a, b) => b.cost - a.cost);
	} catch (err) {
		console.warn(
			`[observability] getLlmSpendByModel crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return [];
	}
}

/**
 * Sum tokens + cost grouped by source (margaret / agent / classifier / other).
 */
export async function getLlmSpendBySource(
	// biome-ignore lint/suspicious/noExplicitAny: see above.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	sinceDays: number,
	opts?: InsightsQueryOptions,
): Promise<LlmSpendBySourceRow[]> {
	try {
		// NOTE (BORD-847): AI spend is workspace-scoped only — `llm_usage_events`
		// has no `channel_id`, so `opts.channelId` is ignored here. The date
		// window (fromIso/toIso) IS honoured.
		// biome-ignore lint/suspicious/noExplicitAny: see above.
		let query = (admin as any)
			.from("llm_usage_events")
			.select("source, input_tokens, output_tokens, total_tokens, cost_usd")
			.eq("workspace_id", workspaceId)
			.gte("created_at", resolveSinceIso(sinceDays, opts));
		if (opts?.toIso) query = query.lte("created_at", opts.toIso);
		const { data, error } = await query.limit(50000);

		if (error) {
			console.warn(
				`[observability] getLlmSpendBySource failed: ${error.message}`,
			);
			return [];
		}

		const agg = new Map<string, { tokens: number; cost: number }>();
		for (const row of (data ?? []) as Array<{
			source: string;
			input_tokens: number | null;
			output_tokens: number | null;
			total_tokens: number | null;
			cost_usd: number | string | null;
		}>) {
			const tokens =
				row.total_tokens ?? (row.input_tokens ?? 0) + (row.output_tokens ?? 0);
			const entry = agg.get(row.source) ?? { tokens: 0, cost: 0 };
			entry.tokens += tokens;
			entry.cost += coerceCost(row.cost_usd);
			agg.set(row.source, entry);
		}

		return Array.from(agg.entries())
			.map(([source, v]) => ({
				source,
				tokens: v.tokens,
				cost: Math.round(v.cost * 1_000_000) / 1_000_000,
			}))
			.sort((a, b) => b.cost - a.cost);
	} catch (err) {
		console.warn(
			`[observability] getLlmSpendBySource crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return [];
	}
}

// ─── Messaging funnel queries ───

/**
 * Messaging funnel counts over the last `sinceDays` days.
 *
 * Counts rows in `messaging_events` by `event_type`. In BORD-220's schema
 * the event types are dotted (`message.sent`, `message.inbound_received`,
 * `message.status_updated`); we also accept the shorter BORD-215 spec names
 * (`sent`, `received`, `delivered`, `read`, `failed`) for forward
 * compatibility. `delivered` / `read` / `failed` are derived from the
 * `status_updated` payload.
 */
export async function getMessagingFunnel(
	// biome-ignore lint/suspicious/noExplicitAny: see above.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	sinceDays: number,
	opts?: InsightsQueryOptions,
): Promise<MessagingFunnel> {
	const empty: MessagingFunnel = {
		sent: 0,
		delivered: 0,
		read: 0,
		failed: 0,
		received: 0,
	};

	try {
		// biome-ignore lint/suspicious/noExplicitAny: evolving schema.
		let query = (admin as any)
			.from("messaging_events")
			.select("event_type, payload")
			.eq("workspace_id", workspaceId)
			.gte("created_at", resolveSinceIso(sinceDays, opts));
		// BORD-847: messaging_events HAS channel_id (BORD-848) → scope by channel.
		if (opts?.channelId) query = query.eq("channel_id", opts.channelId);
		if (opts?.toIso) query = query.lte("created_at", opts.toIso);
		const { data, error } = await query.limit(100000);

		if (error) {
			console.warn(
				`[observability] getMessagingFunnel failed: ${error.message}`,
			);
			return empty;
		}

		// Internal mutable accumulator; frozen into a MessagingFunnel on return.
		const funnel = {
			sent: 0,
			delivered: 0,
			read: 0,
			failed: 0,
			received: 0,
		};
		for (const row of (data ?? []) as Array<{
			event_type: string;
			payload: { status?: string } | null;
		}>) {
			switch (row.event_type) {
				case "message.sent":
				case "sent":
					funnel.sent += 1;
					break;
				case "message.inbound_received":
				case "received":
					funnel.received += 1;
					break;
				case "delivered":
					funnel.delivered += 1;
					break;
				case "read":
					funnel.read += 1;
					break;
				case "failed":
					funnel.failed += 1;
					break;
				case "message.status_updated": {
					const status = row.payload?.status;
					if (status === "delivered") funnel.delivered += 1;
					else if (status === "read") funnel.read += 1;
					else if (status === "failed") funnel.failed += 1;
					break;
				}
				default:
					break;
			}
		}
		return funnel;
	} catch (err) {
		console.warn(
			`[observability] getMessagingFunnel crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return empty;
	}
}

// ─── Campaign MM Insights ───

/**
 * BORD-356: Per-campaign daily Meta MM Insights metrics.
 *
 * Reads from `campaign_mm_metrics` which is populated by the Insights API
 * polling cron (wired up in a follow-on ticket). When the table has no rows
 * for the campaign the function returns empty arrays with the static benchmark
 * constants — callers can use the benchmarks even before polling is live.
 *
 * Returns a stable shape so the analytics UI can render benchmark comparisons
 * regardless of whether historical data is available.
 */
export interface CampaignMmMetrics {
	readonly dates: string[];
	readonly sent: number[];
	readonly delivered: number[];
	readonly readCount: number[];
	readonly clicked: number[];
	/** Meta industry-average read rate (~65 %). */
	readonly benchmarkReadRate: number;
	/** Meta industry-average click rate (~5 %). */
	readonly benchmarkClickRate: number;
}

export async function fetchCampaignMmMetrics(
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag new columns.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	campaignId: string,
): Promise<CampaignMmMetrics> {
	const empty: CampaignMmMetrics = {
		dates: [],
		sent: [],
		delivered: [],
		readCount: [],
		clicked: [],
		benchmarkReadRate: 0.65,
		benchmarkClickRate: 0.05,
	};

	try {
		// biome-ignore lint/suspicious/noExplicitAny: campaign_mm_metrics not yet in generated types.
		const { data, error } = await (admin as any)
			.from("campaign_mm_metrics")
			.select("date, sent, delivered, read_count, clicked")
			.eq("campaign_id", campaignId)
			.order("date", { ascending: true })
			.limit(365);

		if (error) {
			console.warn(
				`[observability] fetchCampaignMmMetrics failed for ${campaignId}: ${error.message}`,
			);
			return empty;
		}

		const rows = (data ?? []) as Array<{
			date: string;
			sent: number;
			delivered: number;
			read_count: number;
			clicked: number;
		}>;

		return {
			dates: rows.map((r) => r.date),
			sent: rows.map((r) => r.sent ?? 0),
			delivered: rows.map((r) => r.delivered ?? 0),
			readCount: rows.map((r) => r.read_count ?? 0),
			clicked: rows.map((r) => r.clicked ?? 0),
			benchmarkReadRate: 0.65,
			benchmarkClickRate: 0.05,
		};
	} catch (err) {
		console.warn(
			`[observability] fetchCampaignMmMetrics crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return empty;
	}
}

/**
 * Daily messaging trend for the last `days` days.
 * Returns sent/delivered/received per day (ISO date string).
 */
export async function getMessagingTrend(
	// biome-ignore lint/suspicious/noExplicitAny: see above.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	days: number,
	opts?: InsightsQueryOptions,
): Promise<MessagingTrendPoint[]> {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: evolving schema.
		let query = (admin as any)
			.from("messaging_events")
			.select("event_type, payload, created_at")
			.eq("workspace_id", workspaceId)
			.gte("created_at", resolveSinceIso(days, opts));
		// BORD-847: scope to a single channel when requested.
		if (opts?.channelId) query = query.eq("channel_id", opts.channelId);
		if (opts?.toIso) query = query.lte("created_at", opts.toIso);
		const { data, error } = await query
			.order("created_at", { ascending: true })
			.limit(100000);

		if (error) {
			console.warn(
				`[observability] getMessagingTrend failed: ${error.message}`,
			);
			return [];
		}

		const byDay = new Map<
			string,
			{ sent: number; delivered: number; received: number }
		>();
		const ensure = (key: string) => {
			const e = byDay.get(key) ?? { sent: 0, delivered: 0, received: 0 };
			byDay.set(key, e);
			return e;
		};

		for (const row of (data ?? []) as Array<{
			event_type: string;
			payload: { status?: string } | null;
			created_at: string;
		}>) {
			const d = toDateKey(row.created_at);
			const e = ensure(d);
			if (row.event_type === "message.sent" || row.event_type === "sent") {
				e.sent += 1;
			} else if (
				row.event_type === "message.inbound_received" ||
				row.event_type === "received"
			) {
				e.received += 1;
			} else if (
				row.event_type === "delivered" ||
				(row.event_type === "message.status_updated" &&
					row.payload?.status === "delivered")
			) {
				e.delivered += 1;
			}
		}

		return Array.from(byDay.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([date, v]) => ({ date, ...v }));
	} catch (err) {
		console.warn(
			`[observability] getMessagingTrend crashed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return [];
	}
}
