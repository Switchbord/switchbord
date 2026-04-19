/**
 * BORD-225: LLM model pricing module
 *
 * Fetches pricing data from the llm_model_pricing table and provides
 * cost calculation functions. Replaces the hardcoded MODEL_PRICING maps
 * that were previously in rollup.ts and ai-insights.ts.
 *
 * Also provides updateDailyRollupCosts() to backfill estimated_cost
 * in analytics_daily_token_spend using the pricing table.
 *
 * Also provides checkTokenSpendSpike() for the spike alert job.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types";
import { keys, resolveSupabaseServerKey } from "../keys";

// ─── Types ───

export interface ModelPricingRow {
	readonly model: string;
	readonly promptCostPerMillion: number;
	readonly completionCostPerMillion: number;
	readonly effectiveDate: string;
}

export interface CostBreakdown {
	readonly model: string;
	readonly promptCostUsd: number;
	readonly completionCostUsd: number;
	readonly totalCostUsd: number;
}

export interface SpikeAlertResult {
	readonly spikeDetected: boolean;
	readonly currentSpend: number;
	readonly averageSpend: number;
	readonly factor: number;
}

// ─── Admin client (avoids circular import from ./impl) ───

const createPricingClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabaseServerKey(env),
	);
};

// The new pricing table is not yet in the generated Database type.
type UntypedClient = SupabaseClient<any>;

const asUntyped = (admin: SupabaseClient<Database>): UntypedClient =>
	admin as UntypedClient;

// ─── Pricing cache ───

let pricingCache: Map<string, ModelPricingRow> | null = null;
let pricingCacheExpiry = 0;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Fetch all pricing rows from the llm_model_pricing table.
 * Results are cached for 5 minutes to reduce DB load.
 */
export const getModelPricing = async (): Promise<
	readonly ModelPricingRow[]
> => {
	const now = Date.now();
	if (pricingCache && now < pricingCacheExpiry) {
		return Array.from(pricingCache.values());
	}

	const admin = createPricingClient();
	const untyped = asUntyped(admin);

	const result = await untyped
		.from("llm_model_pricing")
		.select("model, prompt_cost_per_million, completion_cost_per_million, effective_date")
		.order("model");

	if (result.error) {
		console.warn(
			`[pricing] getModelPricing query failed: ${result.error.message}`,
		);
		// Return stale cache if available, else empty
		return pricingCache ? Array.from(pricingCache.values()) : [];
	}

	const rows: ModelPricingRow[] = (result.data ?? []).map(
		(row: Record<string, unknown>) => ({
			model: row.model as string,
			promptCostPerMillion: Number(row.prompt_cost_per_million),
			completionCostPerMillion: Number(row.completion_cost_per_million),
			effectiveDate: String(row.effective_date),
		}),
	);

	pricingCache = new Map(rows.map((r) => [r.model, r]));
	pricingCacheExpiry = now + CACHE_TTL_MS;

	return rows;
};

/**
 * Look up pricing for a specific model, with prefix-based fallback.
 * E.g. "gpt-4o-2024-08-06" will match "gpt-4o".
 */
const resolvePricing = (
	model: string,
	pricingMap: Map<string, ModelPricingRow>,
): ModelPricingRow | null => {
	// Exact match
	const exact = pricingMap.get(model);
	if (exact) return exact;

	// Prefix match: model name starts with a known key, or vice-versa
	for (const [key, pricing] of pricingMap.entries()) {
		if (model.startsWith(key) || key.startsWith(model)) return pricing;
	}

	return null;
};

/**
 * Calculate cost for a single LLM call based on the pricing table.
 *
 * @param model - The model name (e.g. "gpt-4o")
 * @param promptTokens - Number of input/prompt tokens
 * @param completionTokens - Number of output/completion tokens
 * @returns CostBreakdown with prompt, completion, and total cost in USD
 */
export const calculateCost = async (
	model: string,
	promptTokens: number,
	completionTokens: number,
): Promise<CostBreakdown> => {
	const rows = await getModelPricing();
	const pricingMap = new Map(rows.map((r) => [r.model, r]));
	const pricing = resolvePricing(model, pricingMap);

	if (!pricing) {
		return {
			model,
			promptCostUsd: 0,
			completionCostUsd: 0,
			totalCostUsd: 0,
		};
	}

	const promptCostUsd =
		(promptTokens / 1_000_000) * pricing.promptCostPerMillion;
	const completionCostUsd =
		(completionTokens / 1_000_000) * pricing.completionCostPerMillion;

	return {
		model,
		promptCostUsd: Math.round(promptCostUsd * 1_000_000) / 1_000_000,
		completionCostUsd:
			Math.round(completionCostUsd * 1_000_000) / 1_000_000,
		totalCostUsd:
			Math.round((promptCostUsd + completionCostUsd) * 1_000_000) /
			1_000_000,
	};
};

/**
 * Backfill estimated_cost in analytics_daily_token_spend using the pricing table.
 *
 * For each row in analytics_daily_token_spend on the target date,
 * re-calculates the cost using the latest pricing data and updates the row.
 *
 * @param targetDate - The date to backfill costs for (defaults to yesterday UTC)
 * @returns Number of rows updated
 */
export const updateDailyRollupCosts = async (
	targetDate?: Date,
): Promise<{ date: string; rowsUpdated: number }> => {
	const date = targetDate ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
	const dateStr = date.toISOString().slice(0, 10);

	console.info(`[pricing] Updating daily rollup costs for ${dateStr}`);

	const admin = createPricingClient();
	const untyped = asUntyped(admin);

	// Fetch all pricing rows
	const rows = await getModelPricing();
	const pricingMap = new Map(rows.map((r) => [r.model, r]));

	// Fetch all token spend rows for the target date
	const spendResult = await untyped
		.from("analytics_daily_token_spend")
		.select(
			"id, model, prompt_tokens, completion_tokens",
		)
		.eq("date", dateStr)
		.limit(50000);

	if (spendResult.error) {
		throw new Error(
			`updateDailyRollupCosts query failed: ${spendResult.error.message}`,
		);
	}

	const spendRows = spendResult.data ?? [];
	let rowsUpdated = 0;

	for (const row of spendRows) {
		const pricing = resolvePricing(
			row.model as string,
			pricingMap,
		);
		if (!pricing) continue;

		const promptTokens = Number(row.prompt_tokens) ?? 0;
		const completionTokens = Number(row.completion_tokens) ?? 0;

		const estimatedCost =
			(promptTokens / 1_000_000) * pricing.promptCostPerMillion +
			(completionTokens / 1_000_000) *
				pricing.completionCostPerMillion;

		const roundedCost = Math.round(estimatedCost * 1_000_000) / 1_000_000;

		const { error: updateError } = await untyped
			.from("analytics_daily_token_spend")
			.update({
				estimated_cost: roundedCost,
				updated_at: new Date().toISOString(),
			})
			.eq("id", row.id);

		if (updateError) {
			console.warn(
				`[pricing] Failed to update cost for row ${row.id}: ${updateError.message}`,
			);
		} else {
			rowsUpdated += 1;
		}
	}

	console.info(
		`[pricing] Updated costs for ${rowsUpdated}/${spendRows.length} rows on ${dateStr}`,
	);

	return { date: dateStr, rowsUpdated };
};

// ─── Spike alert ───

/**
 * Compute estimated cost from token counts and pricing map.
 */
const computeCostFromMap = (
	model: string,
	promptTokens: number,
	completionTokens: number,
	pricingMap: Map<string, ModelPricingRow>,
): number => {
	const pricing = resolvePricing(model, pricingMap);
	if (!pricing) return 0;

	const promptCost = (promptTokens / 1_000_000) * pricing.promptCostPerMillion;
	const completionCost =
		(completionTokens / 1_000_000) * pricing.completionCostPerMillion;

	return promptCost + completionCost;
};

/**
 * Check whether the last hour's token spend exceeds 3x the rolling 7-day average.
 *
 * Algorithm:
 * 1. Query llm_usage_events for the last hour → sum estimated cost
 * 2. Query llm_usage_events for the last 7 days (excluding current hour) → sum / 167 = avg hourly
 * 3. If current > 3 * average → spike detected
 *
 * Returns { spikeDetected, currentSpend, averageSpend, factor }.
 */
export const checkTokenSpendSpike = async (): Promise<SpikeAlertResult> => {
	const admin = createPricingClient();
	const untyped = asUntyped(admin);

	const now = new Date();
	const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
	const sevenDaysAgo = new Date(
		now.getTime() - 7 * 24 * 60 * 60 * 1000,
	).toISOString();

	// Fetch pricing data
	const pricingRows = await getModelPricing();
	const pricingMap = new Map(pricingRows.map((r) => [r.model, r]));

	// Query last hour's usage
	const lastHourResult = await untyped
		.from("llm_usage_events")
		.select("model, input_tokens, output_tokens")
		.gte("created_at", oneHourAgo)
		.limit(100000);

	if (lastHourResult.error) {
		console.warn(
			`[spike-alert] Failed to query last hour usage: ${lastHourResult.error.message}`,
		);
		return {
			spikeDetected: false,
			currentSpend: 0,
			averageSpend: 0,
			factor: 0,
		};
	}

	// Query last 7 days' usage (excluding the current hour to avoid double-counting)
	const sevenDayResult = await untyped
		.from("llm_usage_events")
		.select("model, input_tokens, output_tokens")
		.gte("created_at", sevenDaysAgo)
		.lt("created_at", oneHourAgo)
		.limit(500000);

	if (sevenDayResult.error) {
		console.warn(
			`[spike-alert] Failed to query 7-day usage: ${sevenDayResult.error.message}`,
		);
		return {
			spikeDetected: false,
			currentSpend: 0,
			averageSpend: 0,
			factor: 0,
		};
	}

	// Calculate current hour spend
	let currentSpend = 0;
	for (const row of lastHourResult.data ?? []) {
		currentSpend += computeCostFromMap(
			row.model as string,
			Number(row.input_tokens) ?? 0,
			Number(row.output_tokens) ?? 0,
			pricingMap,
		);
	}

	// Calculate 7-day total spend, then derive average hourly spend
	let sevenDayTotalSpend = 0;
	for (const row of sevenDayResult.data ?? []) {
		sevenDayTotalSpend += computeCostFromMap(
			row.model as string,
			Number(row.input_tokens) ?? 0,
			Number(row.output_tokens) ?? 0,
			pricingMap,
		);
	}

	// 7 days minus the current hour = 167 hours
	const hoursInPeriod = 7 * 24 - 1;
	const averageSpend =
		hoursInPeriod > 0 ? sevenDayTotalSpend / hoursInPeriod : 0;

	// Spike detection: current exceeds 3x average
	const factor = averageSpend > 0 ? currentSpend / averageSpend : 0;
	const spikeDetected = factor >= 3;

	if (spikeDetected) {
		console.warn(
			`[spike-alert] ⚠️ TOKEN SPEND SPIKE DETECTED! ` +
				`Current hourly spend: $${currentSpend.toFixed(4)}, ` +
				`7-day avg hourly: $${averageSpend.toFixed(4)}, ` +
				`Factor: ${factor.toFixed(2)}x`,
		);
		// Optionally: create a Linear issue here via Linear API
		// This would require LINEAR_API_KEY env var and a POST to Linear's GraphQL API
	} else {
		console.info(
			`[spike-alert] No spike detected. Current: $${currentSpend.toFixed(4)}, ` +
				`Avg: $${averageSpend.toFixed(4)}, Factor: ${factor.toFixed(2)}x`,
		);
	}

	return {
		spikeDetected,
		currentSpend: Math.round(currentSpend * 1_000_000) / 1_000_000,
		averageSpend: Math.round(averageSpend * 1_000_000) / 1_000_000,
		factor: Math.round(factor * 100) / 100,
	};
};
