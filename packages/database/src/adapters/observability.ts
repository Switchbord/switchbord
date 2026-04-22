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

const daysAgoIso = (days: number): string =>
	new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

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
): Promise<LlmSpendByModelRow[]> {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: select on evolving schema.
		const { data, error } = await (admin as any)
			.from("llm_usage_events")
			.select("model, input_tokens, output_tokens, total_tokens, cost_usd")
			.eq("workspace_id", workspaceId)
			.gte("created_at", daysAgoIso(sinceDays))
			.limit(50000);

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
): Promise<LlmSpendBySourceRow[]> {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: see above.
		const { data, error } = await (admin as any)
			.from("llm_usage_events")
			.select("source, input_tokens, output_tokens, total_tokens, cost_usd")
			.eq("workspace_id", workspaceId)
			.gte("created_at", daysAgoIso(sinceDays))
			.limit(50000);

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
		const { data, error } = await (admin as any)
			.from("messaging_events")
			.select("event_type, payload")
			.eq("workspace_id", workspaceId)
			.gte("created_at", daysAgoIso(sinceDays))
			.limit(100000);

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

/**
 * Daily messaging trend for the last `days` days.
 * Returns sent/delivered/received per day (ISO date string).
 */
export async function getMessagingTrend(
	// biome-ignore lint/suspicious/noExplicitAny: see above.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	days: number,
): Promise<MessagingTrendPoint[]> {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: evolving schema.
		const { data, error } = await (admin as any)
			.from("messaging_events")
			.select("event_type, payload, created_at")
			.eq("workspace_id", workspaceId)
			.gte("created_at", daysAgoIso(days))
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
