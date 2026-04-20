/**
 * BORD-129: Agent evaluation — track quality, A/B test models, monitor token spend
 *
 * Provides functions for recording and querying agent evaluation data.
 * Uses the agent_evaluations table for quality metrics and the
 * pricing module for cost estimates.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../impl";
import { calculateCost } from "../pricing";

// ─── Types ───

export interface AgentEvaluationInput {
	readonly agentId: string;
	readonly conversationId?: string;
	readonly model: string;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly latencyMs?: number;
	readonly totalLatencyMs?: number;
	readonly userRating?: number;
	readonly autoScore?: number;
	readonly feedbackText?: string;
}

export interface AgentEvaluationRecord {
	readonly id: string;
	readonly workspaceId: string;
	readonly agentId: string;
	readonly conversationId: string | null;
	readonly model: string;
	readonly inputTokens: number | null;
	readonly outputTokens: number | null;
	readonly latencyMs: number | null;
	readonly totalLatencyMs: number | null;
	readonly userRating: number | null;
	readonly autoScore: number | null;
	readonly feedbackText: string | null;
	readonly createdAt: string;
}

export type InsightsPeriod = "day" | "week" | "month";

export interface AgentPerformanceSummary {
	readonly avgUserRating: number | null;
	readonly avgAutoScore: number | null;
	readonly avgLatencyMs: number | null;
	readonly avgTotalLatencyMs: number | null;
	readonly totalInputTokens: number;
	readonly totalOutputTokens: number;
	readonly totalRuns: number;
	readonly estimatedCostUsd: number;
}

export interface ModelComparisonEntry {
	readonly model: string;
	readonly avgUserRating: number | null;
	readonly avgAutoScore: number | null;
	readonly avgLatencyMs: number | null;
	readonly avgInputTokens: number;
	readonly avgOutputTokens: number;
	readonly estimatedCostUsd: number;
	readonly runCount: number;
}

export interface ModelComparisonResult {
	readonly period: InsightsPeriod;
	readonly models: readonly ModelComparisonEntry[];
}

// ─── Helpers ───

const PERIOD_LOOKBACK_MS: Record<InsightsPeriod, number> = {
	day: 24 * 60 * 60 * 1000,
	week: 7 * 24 * 60 * 60 * 1000,
	month: 30 * 24 * 60 * 60 * 1000,
};

// The new tables are not yet in the generated Database type.
// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
type UntypedClient = SupabaseClient<any>;

// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
const asUntyped = (admin: SupabaseClient<any>): UntypedClient => admin;

// ─── Functions ───

/**
 * Record a new agent evaluation.
 */
export const recordEvaluation = async (
	workspaceId: string,
	evaluation: AgentEvaluationInput,
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<AgentEvaluationRecord> => {
	const admin = adminOverride ?? createAdminClient();
	const untyped = asUntyped(admin);

	const row = {
		workspace_id: workspaceId,
		agent_id: evaluation.agentId,
		conversation_id: evaluation.conversationId ?? null,
		model: evaluation.model,
		input_tokens: evaluation.inputTokens ?? null,
		output_tokens: evaluation.outputTokens ?? null,
		latency_ms: evaluation.latencyMs ?? null,
		total_latency_ms: evaluation.totalLatencyMs ?? null,
		user_rating:
			evaluation.userRating != null &&
			evaluation.userRating >= 1 &&
			evaluation.userRating <= 5
				? evaluation.userRating
				: null,
		auto_score:
			evaluation.autoScore != null &&
			evaluation.autoScore >= 0 &&
			evaluation.autoScore <= 1
				? evaluation.autoScore
				: null,
		feedback_text: evaluation.feedbackText ?? null,
	};

	const result = await untyped
		.from("agent_evaluations")
		.insert(row)
		.select("*")
		.single();

	if (result.error) {
		throw new Error(`recordEvaluation: ${result.error.message}`);
	}

	return mapEvaluationRow(result.data);
};

/**
 * Fetch evaluations for a specific agent with optional time period filter.
 * Returns raw evaluation records, ordered by created_at descending.
 */
export const getAgentEvaluations = async (
	workspaceId: string,
	agentId: string,
	period?: InsightsPeriod,
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<readonly AgentEvaluationRecord[]> => {
	try {
		const admin = adminOverride ?? createAdminClient();
		const untyped = asUntyped(admin);

		let query = untyped
			.from("agent_evaluations")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("agent_id", agentId)
			.order("created_at", { ascending: false })
			.limit(1000);

		if (period) {
			const lookbackStart = new Date(
				Date.now() - PERIOD_LOOKBACK_MS[period],
			).toISOString();
			query = query.gte("created_at", lookbackStart);
		}

		const result = await query;

		if (result.error) {
			console.warn(
				`[agent-evaluation] getAgentEvaluations query failed: ${result.error.message}`,
			);
			return [];
		}

		return (result.data ?? []).map(mapEvaluationRow);
	} catch (err) {
		console.warn(
			`[agent-evaluation] getAgentEvaluations failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return [];
	}
};

/**
 * Get a performance summary for a specific agent.
 * Aggregates: average user rating, average auto score, average latency,
 * token usage breakdown, total runs, and estimated cost.
 */
export const getAgentPerformanceSummary = async (
	workspaceId: string,
	agentId: string,
	period: InsightsPeriod = "week",
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<AgentPerformanceSummary> => {
	try {
		const admin = adminOverride ?? createAdminClient();
		const untyped = asUntyped(admin);

		const lookbackStart = new Date(
			Date.now() - PERIOD_LOOKBACK_MS[period],
		).toISOString();

		const result = await untyped
			.from("agent_evaluations")
			.select(
				"user_rating, auto_score, latency_ms, total_latency_ms, input_tokens, output_tokens, model",
			)
			.eq("workspace_id", workspaceId)
			.eq("agent_id", agentId)
			.gte("created_at", lookbackStart)
			.limit(50000);

		if (result.error) {
			console.warn(
				`[agent-evaluation] getAgentPerformanceSummary query failed: ${result.error.message}`,
			);
			return emptySummary();
		}

		const rows = result.data ?? [];
		if (rows.length === 0) return emptySummary();

		let ratingSum = 0;
		let ratingCount = 0;
		let autoScoreSum = 0;
		let autoScoreCount = 0;
		let latencySum = 0;
		let latencyCount = 0;
		let totalLatencySum = 0;
		let totalLatencyCount = 0;
		let totalInputTokens = 0;
		let totalOutputTokens = 0;
		// For cost we accumulate per-model token counts
		const modelTokenMap = new Map<
			string,
			{ inputTokens: number; outputTokens: number }
		>();

		for (const row of rows) {
			if (row.user_rating != null) {
				ratingSum += Number(row.user_rating);
				ratingCount += 1;
			}
			if (row.auto_score != null) {
				autoScoreSum += Number(row.auto_score);
				autoScoreCount += 1;
			}
			if (row.latency_ms != null) {
				latencySum += Number(row.latency_ms);
				latencyCount += 1;
			}
			if (row.total_latency_ms != null) {
				totalLatencySum += Number(row.total_latency_ms);
				totalLatencyCount += 1;
			}
			totalInputTokens += Number(row.input_tokens) ?? 0;
			totalOutputTokens += Number(row.output_tokens) ?? 0;

			// Accumulate per-model for cost calculation
			const model = row.model as string;
			const existing = modelTokenMap.get(model) ?? {
				inputTokens: 0,
				outputTokens: 0,
			};
			existing.inputTokens += Number(row.input_tokens) ?? 0;
			existing.outputTokens += Number(row.output_tokens) ?? 0;
			modelTokenMap.set(model, existing);
		}

		// Calculate estimated cost using pricing module
		let estimatedCostUsd = 0;
		for (const [model, tokens] of modelTokenMap.entries()) {
			const cost = await calculateCost(
				model,
				tokens.inputTokens,
				tokens.outputTokens,
			);
			estimatedCostUsd += cost.totalCostUsd;
		}

		return {
			avgUserRating: ratingCount > 0 ? ratingSum / ratingCount : null,
			avgAutoScore: autoScoreCount > 0 ? autoScoreSum / autoScoreCount : null,
			avgLatencyMs:
				latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
			avgTotalLatencyMs:
				totalLatencyCount > 0
					? Math.round(totalLatencySum / totalLatencyCount)
					: null,
			totalInputTokens,
			totalOutputTokens,
			totalRuns: rows.length,
			estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
		};
	} catch (err) {
		console.warn(
			`[agent-evaluation] getAgentPerformanceSummary failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return emptySummary();
	}
};

/**
 * Compare performance across models within a workspace.
 * For each model: avg rating, avg latency, avg token usage, avg cost, run count.
 * Helps decide which model to use.
 */
export const getModelComparison = async (
	workspaceId: string,
	period: InsightsPeriod = "week",
	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	adminOverride?: SupabaseClient<any>,
): Promise<ModelComparisonResult> => {
	try {
		const admin = adminOverride ?? createAdminClient();
		const untyped = asUntyped(admin);

		const lookbackStart = new Date(
			Date.now() - PERIOD_LOOKBACK_MS[period],
		).toISOString();

		const result = await untyped
			.from("agent_evaluations")
			.select(
				"model, user_rating, auto_score, latency_ms, input_tokens, output_tokens",
			)
			.eq("workspace_id", workspaceId)
			.gte("created_at", lookbackStart)
			.limit(50000);

		if (result.error) {
			console.warn(
				`[agent-evaluation] getModelComparison query failed: ${result.error.message}`,
			);
			return { period, models: [] };
		}

		const rows = result.data ?? [];
		if (rows.length === 0) return { period, models: [] };

		// Aggregate per model
		const modelAgg = new Map<
			string,
			{
				ratingSum: number;
				ratingCount: number;
				autoScoreSum: number;
				autoScoreCount: number;
				latencySum: number;
				latencyCount: number;
				inputTokenSum: number;
				outputTokenSum: number;
				runCount: number;
			}
		>();

		for (const row of rows) {
			const model = row.model as string;
			const existing = modelAgg.get(model) ?? {
				ratingSum: 0,
				ratingCount: 0,
				autoScoreSum: 0,
				autoScoreCount: 0,
				latencySum: 0,
				latencyCount: 0,
				inputTokenSum: 0,
				outputTokenSum: 0,
				runCount: 0,
			};
			if (row.user_rating != null) {
				existing.ratingSum += Number(row.user_rating);
				existing.ratingCount += 1;
			}
			if (row.auto_score != null) {
				existing.autoScoreSum += Number(row.auto_score);
				existing.autoScoreCount += 1;
			}
			if (row.latency_ms != null) {
				existing.latencySum += Number(row.latency_ms);
				existing.latencyCount += 1;
			}
			existing.inputTokenSum += Number(row.input_tokens) ?? 0;
			existing.outputTokenSum += Number(row.output_tokens) ?? 0;
			existing.runCount += 1;
			modelAgg.set(model, existing);
		}

		const entries: ModelComparisonEntry[] = [];

		for (const [model, agg] of modelAgg.entries()) {
			const cost = await calculateCost(
				model,
				agg.inputTokenSum,
				agg.outputTokenSum,
			);
			entries.push({
				model,
				avgUserRating:
					agg.ratingCount > 0 ? agg.ratingSum / agg.ratingCount : null,
				avgAutoScore:
					agg.autoScoreCount > 0 ? agg.autoScoreSum / agg.autoScoreCount : null,
				avgLatencyMs:
					agg.latencyCount > 0
						? Math.round(agg.latencySum / agg.latencyCount)
						: null,
				avgInputTokens:
					agg.runCount > 0 ? Math.round(agg.inputTokenSum / agg.runCount) : 0,
				avgOutputTokens:
					agg.runCount > 0 ? Math.round(agg.outputTokenSum / agg.runCount) : 0,
				estimatedCostUsd: cost.totalCostUsd,
				runCount: agg.runCount,
			});
		}

		// Sort by run count descending
		entries.sort((a, b) => b.runCount - a.runCount);

		return { period, models: entries };
	} catch (err) {
		console.warn(
			`[agent-evaluation] getModelComparison failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, models: [] };
	}
};

// ─── Row mapper ───

const mapEvaluationRow = (
	row: Record<string, unknown>,
): AgentEvaluationRecord => ({
	id: row.id as string,
	workspaceId: row.workspace_id as string,
	agentId: row.agent_id as string,
	conversationId: row.conversation_id as string | null,
	model: row.model as string,
	inputTokens: row.input_tokens as number | null,
	outputTokens: row.output_tokens as number | null,
	latencyMs: row.latency_ms as number | null,
	totalLatencyMs: row.total_latency_ms as number | null,
	userRating: row.user_rating as number | null,
	autoScore: row.auto_score as number | null,
	feedbackText: row.feedback_text as string | null,
	createdAt: row.created_at as string,
});

const emptySummary = (): AgentPerformanceSummary => ({
	avgUserRating: null,
	avgAutoScore: null,
	avgLatencyMs: null,
	avgTotalLatencyMs: null,
	totalInputTokens: 0,
	totalOutputTokens: 0,
	totalRuns: 0,
	estimatedCostUsd: 0,
});
