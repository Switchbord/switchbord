/**
 * BORD-215 Phase 1: LLM usage emitter with cost computation.
 *
 * Thin wrapper around the existing BORD-217 telemetry (`recordLlmUsage` in
 * ./telemetry.ts). BORD-215 adds:
 *   - workspace-scoped cost_usd derived from llm_model_pricing at write time
 *   - a simpler call signature keyed on { promptTokens, completionTokens } that
 *     matches the Phase-1 spec (see BORD-215 ticket description).
 *
 * This is fire-and-forget: all errors are swallowed and logged. Callers should
 * never await-critical-path on this function.
 */

// Opaque admin-client type. @repo/ai intentionally avoids a direct dependency
// on @supabase/supabase-js (the admin client is created in @repo/database and
// threaded through by callers). We only need the `.from().select()/.insert()`
// surface.
// biome-ignore lint/suspicious/noExplicitAny: deliberately opaque — see note above.
type AdminClientLike = any;

export interface RecordLlmUsageInput {
	readonly workspaceId: string;
	readonly source: "margaret" | "agent" | "classifier" | "other";
	readonly model: string;
	readonly provider?: string;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly actorUserId?: string;
	readonly agentId?: string;
	readonly conversationId?: string;
	readonly durationMs?: number;
	readonly metadata?: Record<string, unknown>;
}

export interface ModelPricingRow {
	readonly model: string;
	readonly input_cost_per_mtok: number;
	readonly output_cost_per_mtok: number;
}

/**
 * Compute cost in USD given prompt/completion token counts and a pricing row
 * (USD per 1M tokens for each direction). Returns `null` if pricing is unknown.
 *
 * Exported separately so it's easy to unit-test without a Supabase mock.
 */
export function computeCostUsd(
	promptTokens: number,
	completionTokens: number,
	pricing:
		| {
				readonly inputCostPerMtok: number;
				readonly outputCostPerMtok: number;
		  }
		| null
		| undefined,
): number | null {
	if (!pricing) return null;
	const dollars =
		(promptTokens * pricing.inputCostPerMtok +
			completionTokens * pricing.outputCostPerMtok) /
		1_000_000;
	// Round to 6dp to match the numeric(12,6) column.
	return Math.round(dollars * 1_000_000) / 1_000_000;
}

/**
 * Look up per-1M-token pricing for a model. Checks both BORD-215's
 * `input_cost_per_mtok` / `output_cost_per_mtok` columns (if present) and
 * the pre-existing BORD-216 `prompt_cost_per_million` / `completion_cost_per_million`
 * columns, whichever the schema surfaces at runtime.
 *
 * Returns `null` when the model is unknown or the query fails — cost is then
 * stored as `null` (meaning "unknown", not "zero").
 */
export async function lookupModelPricing(
	admin: AdminClientLike,
	model: string,
): Promise<{
	readonly inputCostPerMtok: number;
	readonly outputCostPerMtok: number;
} | null> {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: generated types may not include both column pairs yet.
		const { data, error } = await (admin as any)
			.from("llm_model_pricing")
			.select(
				"prompt_cost_per_million, completion_cost_per_million, input_cost_per_million, output_cost_per_million",
			)
			.eq("model", model)
			.limit(1)
			.maybeSingle();

		if (error || !data) return null;

		// Prefer the older USD-denominated BORD-216 columns when populated.
		const row = data as {
			prompt_cost_per_million?: number | null;
			completion_cost_per_million?: number | null;
			input_cost_per_million?: number | null;
			output_cost_per_million?: number | null;
		};

		const promptUsd = row.prompt_cost_per_million;
		const completionUsd = row.completion_cost_per_million;
		if (
			typeof promptUsd === "number" &&
			typeof completionUsd === "number" &&
			(promptUsd > 0 || completionUsd > 0)
		) {
			return {
				inputCostPerMtok: promptUsd,
				outputCostPerMtok: completionUsd,
			};
		}

		// Fall back to the microdollar-denominated BORD-216 mirror columns.
		const inputMicro = row.input_cost_per_million;
		const outputMicro = row.output_cost_per_million;
		if (
			typeof inputMicro === "number" &&
			typeof outputMicro === "number" &&
			(inputMicro > 0 || outputMicro > 0)
		) {
			return {
				inputCostPerMtok: inputMicro / 1_000_000,
				outputCostPerMtok: outputMicro / 1_000_000,
			};
		}

		return null;
	} catch (err) {
		console.warn(
			`[observability] lookupModelPricing(${model}) failed: ${
				err instanceof Error ? err.message : String(err)
			}`,
		);
		return null;
	}
}

/**
 * BORD-215 Phase-1 emitter. Best-effort: never throws.
 *
 * Inserts a row into llm_usage_events with cost_usd populated when pricing
 * is available. Safe to call from hot code paths (onFinish, agent executor).
 *
 * Named `recordLlmUsageWithCost` to disambiguate from the pre-existing
 * BORD-217 `recordLlmUsage` (telemetry.ts) which uses a different call
 * shape and does not populate cost.
 */
export async function recordLlmUsageWithCost(
	admin: AdminClientLike,
	input: RecordLlmUsageInput,
): Promise<void> {
	try {
		const pricing = await lookupModelPricing(admin, input.model);
		const costUsd = computeCostUsd(
			input.promptTokens,
			input.completionTokens,
			pricing,
		);

		// biome-ignore lint/suspicious/noExplicitAny: schema still catching up to generated types.
		const { error } = await (admin as any)
			.from("llm_usage_events")
			.insert({
				workspace_id: input.workspaceId,
				source: input.source,
				model: input.model,
				provider: input.provider ?? null,
				input_tokens: input.promptTokens,
				output_tokens: input.completionTokens,
				total_tokens: input.promptTokens + input.completionTokens,
				cost_usd: costUsd,
				actor_user_id: input.actorUserId ?? null,
				agent_id: input.agentId ?? null,
				conversation_id: input.conversationId ?? null,
				duration_ms: input.durationMs ?? null,
				metadata: input.metadata ?? {},
			});

		if (error) {
			console.warn(
				`[observability] recordLlmUsage insert failed: ${error.message}`,
			);
		}
	} catch (err) {
		console.warn(
			`[observability] recordLlmUsage failed (fail-open): ${
				err instanceof Error ? err.message : String(err)
			}`,
		);
	}
}
