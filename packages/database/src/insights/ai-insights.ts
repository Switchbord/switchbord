/**
 * BORD-222: AI insights query layer
 *
 * Workspace-scoped analytics queries for AI/LLM usage metrics.
 * All functions require workspaceId as the first parameter.
 * Uses createAdminClient() for Supabase queries and fails gracefully with empty results.
 */

import { createAdminClient } from "../impl";
import type { InsightsPeriod } from "./messaging-insights";

// ─── Result types ───

export interface TokenSpendByModelEntry {
	readonly model: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly totalTokens: number;
}

export interface TokenSpendByModelResult {
	readonly period: InsightsPeriod;
	readonly models: readonly TokenSpendByModelEntry[];
}

export interface TokenSpendTrendPoint {
	readonly date: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly totalTokens: number;
}

export interface TokenSpendTrendResult {
	readonly period: InsightsPeriod;
	readonly data: readonly TokenSpendTrendPoint[];
}

export interface AgentUsageEntry {
	readonly agentId: string;
	readonly callCount: number;
	readonly avgDurationMs: number | null;
}

export interface AgentUsageStatsResult {
	readonly period: InsightsPeriod;
	readonly agents: readonly AgentUsageEntry[];
}

export interface CostEstimateEntry {
	readonly model: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly estimatedCostUsd: number;
}

export interface CostEstimateResult {
	readonly period: InsightsPeriod;
	readonly entries: readonly CostEstimateEntry[];
	readonly totalEstimatedCostUsd: number;
}

// ─── Helpers ───

const periodToLookbackMs = (period: InsightsPeriod): number => {
	switch (period) {
		case "day":
			return 24 * 60 * 60 * 1000;
		case "week":
			return 7 * 24 * 60 * 60 * 1000;
		case "month":
			return 30 * 24 * 60 * 60 * 1000;
	}
};

/**
 * Approximate per-1K-token pricing for common models.
 * Falls back to $0.00 if model is unknown.
 * Will be replaced by llm_model_pricing table lookup when available.
 */
const MODEL_PRICING: Record<
	string,
	{ inputPer1k: number; outputPer1k: number }
> = {
	"gpt-4o": { inputPer1k: 0.0025, outputPer1k: 0.01 },
	"gpt-4o-mini": { inputPer1k: 0.00015, outputPer1k: 0.0006 },
	"gpt-4-turbo": { inputPer1k: 0.01, outputPer1k: 0.03 },
	"gpt-3.5-turbo": { inputPer1k: 0.0005, outputPer1k: 0.0015 },
	"claude-3-5-sonnet": { inputPer1k: 0.003, outputPer1k: 0.015 },
	"claude-3-haiku": { inputPer1k: 0.00025, outputPer1k: 0.00125 },
	"claude-3-opus": { inputPer1k: 0.015, outputPer1k: 0.075 },
	"gemini-1.5-pro": { inputPer1k: 0.00125, outputPer1k: 0.005 },
	"gemini-1.5-flash": { inputPer1k: 0.000075, outputPer1k: 0.0003 },
};

const getModelPricing = (model: string) => {
	// Try exact match first, then prefix match
	if (MODEL_PRICING[model]) return MODEL_PRICING[model];

	for (const [key, pricing] of Object.entries(MODEL_PRICING)) {
		if (model.startsWith(key) || key.startsWith(model)) return pricing;
	}

	return { inputPer1k: 0, outputPer1k: 0 };
};

const toDateString = (iso: string): string => iso.slice(0, 10);

// ─── Queries ───

/**
 * Get token spend aggregated by model for the given period.
 */
export const getTokenSpendByModel = async (
	workspaceId: string,
	period: InsightsPeriod = "week",
): Promise<TokenSpendByModelResult> => {
	try {
		const admin = createAdminClient();
		const lookbackStart = new Date(
			Date.now() - periodToLookbackMs(period),
		).toISOString();

		const result = await admin
			.from("llm_usage_events")
			.select("model, input_tokens, output_tokens, total_tokens")
			.eq("workspace_id", workspaceId)
			.gte("created_at", lookbackStart)
			.limit(50000);

		if (result.error) {
			console.warn(
				`[insights] getTokenSpendByModel query failed: ${result.error.message}`,
			);
			return { period, models: [] };
		}

		const agg = new Map<
			string,
			{ inputTokens: number; outputTokens: number; totalTokens: number }
		>();

		for (const row of result.data ?? []) {
			const existing = agg.get(row.model) ?? {
				inputTokens: 0,
				outputTokens: 0,
				totalTokens: 0,
			};
			existing.inputTokens += row.input_tokens ?? 0;
			existing.outputTokens += row.output_tokens ?? 0;
			existing.totalTokens += row.total_tokens ?? 0;
			agg.set(row.model, existing);
		}

		const models = Array.from(agg.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([model, counts]) => ({
				model,
				inputTokens: counts.inputTokens,
				outputTokens: counts.outputTokens,
				totalTokens: counts.totalTokens,
			}));

		return { period, models };
	} catch (err) {
		console.warn(
			`[insights] getTokenSpendByModel failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, models: [] };
	}
};

/**
 * Get daily token spend trend for the given period.
 */
export const getTokenSpendTrend = async (
	workspaceId: string,
	period: InsightsPeriod = "week",
): Promise<TokenSpendTrendResult> => {
	try {
		const admin = createAdminClient();
		const lookbackStart = new Date(
			Date.now() - periodToLookbackMs(period) * 30, // look back 30 periods for trend
		).toISOString();

		const result = await admin
			.from("llm_usage_events")
			.select("created_at, input_tokens, output_tokens, total_tokens")
			.eq("workspace_id", workspaceId)
			.gte("created_at", lookbackStart)
			.order("created_at", { ascending: true })
			.limit(50000);

		if (result.error) {
			console.warn(
				`[insights] getTokenSpendTrend query failed: ${result.error.message}`,
			);
			return { period, data: [] };
		}

		const dailyMap = new Map<
			string,
			{ inputTokens: number; outputTokens: number; totalTokens: number }
		>();

		for (const row of result.data ?? []) {
			const date = toDateString(row.created_at);
			const existing = dailyMap.get(date) ?? {
				inputTokens: 0,
				outputTokens: 0,
				totalTokens: 0,
			};
			existing.inputTokens += row.input_tokens ?? 0;
			existing.outputTokens += row.output_tokens ?? 0;
			existing.totalTokens += row.total_tokens ?? 0;
			dailyMap.set(date, existing);
		}

		const data = Array.from(dailyMap.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([date, counts]) => ({
				date,
				inputTokens: counts.inputTokens,
				outputTokens: counts.outputTokens,
				totalTokens: counts.totalTokens,
			}));

		return { period, data };
	} catch (err) {
		console.warn(
			`[insights] getTokenSpendTrend failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, data: [] };
	}
};

/**
 * Get agent usage stats: calls per agent, average latency.
 */
export const getAgentUsageStats = async (
	workspaceId: string,
	period: InsightsPeriod = "week",
): Promise<AgentUsageStatsResult> => {
	try {
		const admin = createAdminClient();
		const lookbackStart = new Date(
			Date.now() - periodToLookbackMs(period),
		).toISOString();

		const result = await admin
			.from("ai_agent_executions")
			.select("agent_id, duration_ms")
			.eq("workspace_id", workspaceId)
			.gte("created_at", lookbackStart)
			.limit(50000);

		if (result.error) {
			console.warn(
				`[insights] getAgentUsageStats query failed: ${result.error.message}`,
			);
			return { period, agents: [] };
		}

		const agg = new Map<
			string,
			{ callCount: number; totalDurationMs: number; durationCount: number }
		>();

		for (const row of result.data ?? []) {
			const existing = agg.get(row.agent_id) ?? {
				callCount: 0,
				totalDurationMs: 0,
				durationCount: 0,
			};
			existing.callCount += 1;
			if (row.duration_ms != null) {
				existing.totalDurationMs += row.duration_ms;
				existing.durationCount += 1;
			}
			agg.set(row.agent_id, existing);
		}

		const agents = Array.from(agg.entries())
			.sort(([, a], [, b]) => b.callCount - a.callCount)
			.map(([agentId, stats]) => ({
				agentId,
				callCount: stats.callCount,
				avgDurationMs:
					stats.durationCount > 0
						? Math.round(stats.totalDurationMs / stats.durationCount)
						: null,
			}));

		return { period, agents };
	} catch (err) {
		console.warn(
			`[insights] getAgentUsageStats failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, agents: [] };
	}
};

/**
 * Get cost estimate derived from token usage and model pricing.
 * When llm_model_pricing table becomes available, this will query it instead.
 */
export const getCostEstimate = async (
	workspaceId: string,
	period: InsightsPeriod = "week",
): Promise<CostEstimateResult> => {
	try {
		const admin = createAdminClient();
		const lookbackStart = new Date(
			Date.now() - periodToLookbackMs(period),
		).toISOString();

		const result = await admin
			.from("llm_usage_events")
			.select("model, input_tokens, output_tokens")
			.eq("workspace_id", workspaceId)
			.gte("created_at", lookbackStart)
			.limit(50000);

		if (result.error) {
			console.warn(
				`[insights] getCostEstimate query failed: ${result.error.message}`,
			);
			return { period, entries: [], totalEstimatedCostUsd: 0 };
		}

		const agg = new Map<
			string,
			{ inputTokens: number; outputTokens: number }
		>();

		for (const row of result.data ?? []) {
			const existing = agg.get(row.model) ?? {
				inputTokens: 0,
				outputTokens: 0,
			};
			existing.inputTokens += row.input_tokens ?? 0;
			existing.outputTokens += row.output_tokens ?? 0;
			agg.set(row.model, existing);
		}

		let totalCost = 0;
		const entries: CostEstimateEntry[] = [];

		for (const [model, tokens] of agg.entries()) {
			const pricing = getModelPricing(model);
			const cost =
				(tokens.inputTokens / 1000) * pricing.inputPer1k +
				(tokens.outputTokens / 1000) * pricing.outputPer1k;
			totalCost += cost;
			entries.push({
				model,
				inputTokens: tokens.inputTokens,
				outputTokens: tokens.outputTokens,
				estimatedCostUsd: Math.round(cost * 10000) / 10000,
			});
		}

		entries.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd);

		return {
			period,
			entries,
			totalEstimatedCostUsd: Math.round(totalCost * 10000) / 10000,
		};
	} catch (err) {
		console.warn(
			`[insights] getCostEstimate failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, entries: [], totalEstimatedCostUsd: 0 };
	}
};
