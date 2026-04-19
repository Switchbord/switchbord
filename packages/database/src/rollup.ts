/**
 * BORD-221: Daily rollup worker job (analytics.rollup_day)
 *
 * Aggregates raw events into summary tables for fast dashboard queries.
 * - messaging_events → analytics_daily_message_volume
 * - llm_usage_events  → analytics_daily_token_spend + analytics_daily_agent_usage
 *
 * Uses UPSERT (ON CONFLICT DO UPDATE) so rollups are idempotent.
 * Fail-open: logs errors but continues processing other workspaces.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types";
import { keys, resolveSupabaseServerKey } from "../keys";

// ─── Admin client (avoids circular import from ./impl) ───

const createRollupClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabaseServerKey(env),
	);
};

// The new rollup tables are not yet in the generated Database type.
// We use a loosely-typed client for inserts/upserts into those tables.
type UntypedClient = SupabaseClient<any>;

const asUntyped = (admin: SupabaseClient<Database>): UntypedClient =>
	admin as UntypedClient;

// ─── Helpers ───

/**
 * Format a Date as YYYY-MM-DD in UTC.
 */
const toDateString = (d: Date): string =>
	d.toISOString().slice(0, 10);

/**
 * Approximate per-1K-token pricing for common models.
 * Mirrors the pricing table in ai-insights.ts.
 * Will be replaced by llm_model_pricing table lookup when available.
 */
const MODEL_PRICING: Record<string, { inputPer1k: number; outputPer1k: number }> =
	{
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
	if (MODEL_PRICING[model]) return MODEL_PRICING[model];
	for (const [key, pricing] of Object.entries(MODEL_PRICING)) {
		if (model.startsWith(key) || key.startsWith(model)) return pricing;
	}
	return { inputPer1k: 0, outputPer1k: 0 };
};

// ─── Per-workspace rollup functions ───

/**
 * Rollup messaging_events → analytics_daily_message_volume
 * Counts inbound, outbound, and unique conversations for the target date.
 */
const rollupMessageVolume = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	dateStr: string,
): Promise<void> => {
	const dayStart = `${dateStr}T00:00:00.000Z`;
	const dayEnd = `${dateStr}T23:59:59.999Z`;

	// Count outbound messages (message.sent events)
	const outboundResult = await admin
		.from("messaging_events")
		.select("entity_id", { count: "exact", head: true })
		.eq("workspace_id", workspaceId)
		.eq("event_type", "message.sent")
		.gte("created_at", dayStart)
		.lte("created_at", dayEnd);

	if (outboundResult.error) {
		throw new Error(
			`rollupMessageVolume outbound query failed: ${outboundResult.error.message}`,
		);
	}
	const outboundCount = outboundResult.count ?? 0;

	// Count inbound messages (message.inbound_received events)
	const inboundResult = await admin
		.from("messaging_events")
		.select("entity_id", { count: "exact", head: true })
		.eq("workspace_id", workspaceId)
		.eq("event_type", "message.inbound_received")
		.gte("created_at", dayStart)
		.lte("created_at", dayEnd);

	if (inboundResult.error) {
		throw new Error(
			`rollupMessageVolume inbound query failed: ${inboundResult.error.message}`,
		);
	}
	const inboundCount = inboundResult.count ?? 0;

	// Count unique conversations from conversation events
	const convResult = await admin
		.from("messaging_events")
		.select("entity_id")
		.eq("workspace_id", workspaceId)
		.eq("entity_type", "conversation")
		.gte("created_at", dayStart)
		.lte("created_at", dayEnd);

	if (convResult.error) {
		throw new Error(
			`rollupMessageVolume conversation query failed: ${convResult.error.message}`,
		);
	}
	const uniqueConversations = new Set(
		(convResult.data ?? []).map((r) => r.entity_id),
	).size;

	// UPSERT into summary table (uses untyped client since table not in generated types)
	const { error: upsertError } = await asUntyped(admin)
		.from("analytics_daily_message_volume")
		.upsert(
			{
				workspace_id: workspaceId,
				date: dateStr,
				inbound_count: inboundCount,
				outbound_count: outboundCount,
				unique_conversations: uniqueConversations,
				updated_at: new Date().toISOString(),
			},
			{ onConflict: "workspace_id,date" },
		);

	if (upsertError) {
		throw new Error(
			`rollupMessageVolume upsert failed: ${upsertError.message}`,
		);
	}
};

/**
 * Rollup llm_usage_events → analytics_daily_token_spend
 * Aggregates token counts and estimated cost per model for the target date.
 */
const rollupTokenSpend = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	dateStr: string,
): Promise<void> => {
	const dayStart = `${dateStr}T00:00:00.000Z`;
	const dayEnd = `${dateStr}T23:59:59.999Z`;

	const result = await admin
		.from("llm_usage_events")
		.select("model, input_tokens, output_tokens, total_tokens")
		.eq("workspace_id", workspaceId)
		.gte("created_at", dayStart)
		.lte("created_at", dayEnd)
		.limit(50000);

	if (result.error) {
		throw new Error(
			`rollupTokenSpend query failed: ${result.error.message}`,
		);
	}

	// Aggregate by model
	const agg = new Map<
		string,
		{ promptTokens: number; completionTokens: number; totalTokens: number }
	>();

	for (const row of result.data ?? []) {
		const existing = agg.get(row.model) ?? {
			promptTokens: 0,
			completionTokens: 0,
			totalTokens: 0,
		};
		existing.promptTokens += row.input_tokens ?? 0;
		existing.completionTokens += row.output_tokens ?? 0;
		existing.totalTokens += row.total_tokens ?? 0;
		agg.set(row.model, existing);
	}

	// UPSERT each model row (uses untyped client since table not in generated types)
	const untyped = asUntyped(admin);

	for (const [model, tokens] of agg.entries()) {
		const pricing = getModelPricing(model);
		const estimatedCost =
			(tokens.promptTokens / 1000) * pricing.inputPer1k +
			(tokens.completionTokens / 1000) * pricing.outputPer1k;

		const { error: upsertError } = await untyped
			.from("analytics_daily_token_spend")
			.upsert(
				{
					workspace_id: workspaceId,
					date: dateStr,
					model,
					prompt_tokens: tokens.promptTokens,
					completion_tokens: tokens.completionTokens,
					total_tokens: tokens.totalTokens,
					estimated_cost: Math.round(estimatedCost * 1000000) / 1000000,
					updated_at: new Date().toISOString(),
				},
				{ onConflict: "workspace_id,date,model" },
			);

		if (upsertError) {
			throw new Error(
				`rollupTokenSpend upsert failed for model ${model}: ${upsertError.message}`,
			);
		}
	}
};

/**
 * Rollup llm_usage_events → analytics_daily_agent_usage
 * Aggregates call count, avg latency, and success count per agent for the target date.
 */
const rollupAgentUsage = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	dateStr: string,
): Promise<void> => {
	const dayStart = `${dateStr}T00:00:00.000Z`;
	const dayEnd = `${dateStr}T23:59:59.999Z`;

	const result = await admin
		.from("llm_usage_events")
		.select("agent_id, duration_ms, outcome")
		.eq("workspace_id", workspaceId)
		.gte("created_at", dayStart)
		.lte("created_at", dayEnd)
		.limit(50000);

	if (result.error) {
		throw new Error(
			`rollupAgentUsage query failed: ${result.error.message}`,
		);
	}

	// Aggregate by agent_id (only rows where agent_id is non-null)
	const agg = new Map<
		string,
		{
			callCount: number;
			totalDurationMs: number;
			durationCount: number;
			successCount: number;
		}
	>();

	for (const row of result.data ?? []) {
		if (!row.agent_id) continue;
		const existing = agg.get(row.agent_id) ?? {
			callCount: 0,
			totalDurationMs: 0,
			durationCount: 0,
			successCount: 0,
		};
		existing.callCount += 1;
		if (row.duration_ms != null) {
			existing.totalDurationMs += row.duration_ms;
			existing.durationCount += 1;
		}
		if (row.outcome === "success") {
			existing.successCount += 1;
		}
		agg.set(row.agent_id, existing);
	}

	// UPSERT each agent row (uses untyped client since table not in generated types)
	const untyped = asUntyped(admin);

	for (const [agentId, stats] of agg.entries()) {
		const avgLatencyMs =
			stats.durationCount > 0
				? Math.round(stats.totalDurationMs / stats.durationCount)
				: null;

		const { error: upsertError } = await untyped
			.from("analytics_daily_agent_usage")
			.upsert(
				{
					workspace_id: workspaceId,
					date: dateStr,
					agent_id: agentId,
					call_count: stats.callCount,
					avg_latency_ms: avgLatencyMs,
					success_count: stats.successCount,
					updated_at: new Date().toISOString(),
				},
				{ onConflict: "workspace_id,date,agent_id" },
			);

		if (upsertError) {
			throw new Error(
				`rollupAgentUsage upsert failed for agent ${agentId}: ${upsertError.message}`,
			);
		}
	}
};

// ─── Main entry point ───

/**
 * Execute the daily analytics rollup for a given date.
 * Defaults to yesterday UTC.
 *
 * For each workspace with activity on the target date, this function:
 * 1. Aggregates messaging_events → analytics_daily_message_volume
 * 2. Aggregates llm_usage_events → analytics_daily_token_spend
 * 3. Aggregates llm_usage_events → analytics_daily_agent_usage
 *
 * Uses UPSERT so rollups are idempotent (safe to re-run).
 * Fail-open: logs errors but continues processing other workspaces.
 *
 * @returns The date processed and the number of workspaces successfully rolled up.
 */
export const executeDailyRollup = async (
	targetDate?: Date,
): Promise<{ date: string; workspacesProcessed: number }> => {
	const date = targetDate ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
	const dateStr = toDateString(date);

	console.info(`[rollup] Starting daily rollup for ${dateStr}`);

	const admin = createRollupClient();

	// Find distinct workspace IDs that had any activity on the target date.
	// We check both messaging_events and llm_usage_events.
	const [messagingWorkspaces, llmWorkspaces] = await Promise.all([
		admin
			.from("messaging_events")
			.select("workspace_id")
			.gte("created_at", `${dateStr}T00:00:00.000Z`)
			.lte("created_at", `${dateStr}T23:59:59.999Z`),
		admin
			.from("llm_usage_events")
			.select("workspace_id")
			.gte("created_at", `${dateStr}T00:00:00.000Z`)
			.lte("created_at", `${dateStr}T23:59:59.999Z`),
	]);

	const workspaceIds = new Set<string>();

	if (!messagingWorkspaces.error && messagingWorkspaces.data) {
		for (const row of messagingWorkspaces.data) {
			workspaceIds.add(row.workspace_id);
		}
	}
	if (!llmWorkspaces.error && llmWorkspaces.data) {
		for (const row of llmWorkspaces.data) {
			workspaceIds.add(row.workspace_id);
		}
	}

	if (messagingWorkspaces.error) {
		console.warn(
			`[rollup] Failed to query messaging_events for workspace list: ${messagingWorkspaces.error.message}`,
		);
	}
	if (llmWorkspaces.error) {
		console.warn(
			`[rollup] Failed to query llm_usage_events for workspace list: ${llmWorkspaces.error.message}`,
		);
	}

	if (workspaceIds.size === 0) {
		console.info(`[rollup] No workspaces with activity on ${dateStr}`);
		return { date: dateStr, workspacesProcessed: 0 };
	}

	console.info(
		`[rollup] Found ${workspaceIds.size} workspace(s) with activity on ${dateStr}`,
	);

	let workspacesProcessed = 0;

	for (const workspaceId of workspaceIds) {
		try {
			await Promise.all([
				rollupMessageVolume(admin, workspaceId, dateStr),
				rollupTokenSpend(admin, workspaceId, dateStr),
				rollupAgentUsage(admin, workspaceId, dateStr),
			]);
			workspacesProcessed += 1;
		} catch (err) {
			// Fail-open: log but continue with other workspaces
			console.warn(
				`[rollup] Failed to rollup workspace ${workspaceId} for ${dateStr}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	console.info(
		`[rollup] Completed daily rollup for ${dateStr}: ${workspacesProcessed}/${workspaceIds.size} workspace(s) processed`,
	);

	return { date: dateStr, workspacesProcessed };
};
