/**
 * LLM Usage Telemetry — BORD-217
 *
 * Fail-open telemetry wrapper that records LLM call metadata.
 * Errors are logged but never thrown to the caller.
 */

export type LlmUsageSource = "margaret" | "agent_customer" | "agent_custom";

export type LlmUsageOutcome = "success" | "error" | "timeout";

export interface LlmUsageContext {
  readonly workspaceId: string;
  readonly source: LlmUsageSource;
  readonly sourceRef?: string;
  readonly provider: string;
  readonly model: string;
  readonly actorUserId?: string;
  readonly agentId?: string;
  readonly conversationId?: string;
  readonly requestId?: string;
}

export interface LlmUsageMetrics {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly durationMs?: number;
}

export interface LlmUsageResult {
  readonly outcome: LlmUsageOutcome;
  readonly errorType?: string;
}

/**
 * Record an LLM usage event. Fail-open: errors are logged, never thrown.
 *
 * Call this from onFinish callbacks in Vercel AI SDK streamText calls,
 * or from agent executor hooks.
 */
export async function recordLlmUsage(
  ctx: LlmUsageContext,
  metrics: LlmUsageMetrics,
  result: LlmUsageOutcome | LlmUsageResult,
): Promise<void> {
  const outcome: LlmUsageOutcome =
    typeof result === "string" ? result : result.outcome;
  const errorType =
    typeof result === "string" ? undefined : result.errorType;

  const start = performance.now();

  try {
    // Dynamic import to avoid circular deps — database may not be available in all contexts
    const { createAdminClient } = await import("@repo/database");
    const admin = createAdminClient();

    const { error } = await admin.from("llm_usage_events").insert({
      workspace_id: ctx.workspaceId,
      source: ctx.source,
      source_ref: ctx.sourceRef ?? null,
      provider: ctx.provider,
      model: ctx.model,
      input_tokens: metrics.inputTokens ?? null,
      output_tokens: metrics.outputTokens ?? null,
      total_tokens: metrics.totalTokens ?? null,
      outcome,
      error_type: errorType ?? null,
      actor_user_id: ctx.actorUserId ?? null,
      agent_id: ctx.agentId ?? null,
      conversation_id: ctx.conversationId ?? null,
      request_id: ctx.requestId ?? null,
      duration_ms: metrics.durationMs ?? null,
    });

    if (error) {
      console.error("[llm-telemetry] Insert failed:", error.message);
    }
  } catch (err) {
    // Fail-open: log but never throw
    console.error(
      "[llm-telemetry] recordLlmUsage failed (fail-open):",
      err instanceof Error ? err.message : String(err),
    );
  }

  // Structured log line
  const elapsed = Math.round(performance.now() - start);
  console.log(
    `[llm-telemetry] source=${ctx.source} provider=${ctx.provider} model=${ctx.model} ` +
      `input=${metrics.inputTokens ?? "?"} output=${metrics.outputTokens ?? "?"} ` +
      `outcome=${outcome} duration_ms=${metrics.durationMs ?? "?"} write_ms=${elapsed}`,
  );
}
