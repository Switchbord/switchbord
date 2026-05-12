import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";

type ResponderType = "campaign" | "response_ai";
type FinalizerAction =
	| "created_draft"
	| "duplicate_skipped"
	| "skipped_no_draft";
type ResponderRoute = "draft_reply" | "human_review" | "no_reply" | "opt_out";

type RecordResponderRunProposalInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly idempotencyKey: string;
	readonly responderType: ResponderType;
	readonly finalizerVersion: string;
	readonly responderOutputVersion?: string | null;
	readonly agentId?: string | null;
	readonly agentExecutionId?: string | null;
	readonly draftId?: string | null;
	readonly agentVersion?: string | null;
	readonly triggerSource?: string | null;
	readonly finalizerAction: FinalizerAction;
	readonly route?: ResponderRoute | null;
	readonly intent?: string | null;
	readonly confidence?: number | null;
	readonly provider?: string | null;
	readonly model?: string | null;
	readonly configFingerprint?: string | null;
	readonly configSnapshot?: Record<string, unknown> | null;
	readonly qualification?: unknown;
	readonly attribution?: unknown;
	readonly policyDecisions?: unknown;
	readonly blockedReasons?: readonly string[];
	readonly handoffRequired?: boolean;
	readonly handoffReason?: string | null;
	readonly safetyReasons?: readonly string[];
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly totalTokens?: number;
	readonly costUsdMicros?: number;
	readonly latencyMs?: number | null;
	readonly metadata?: Record<string, unknown> | null;
};

export type RecordResponderRunProposalResult =
	| { readonly action: "created"; readonly runId: string }
	| { readonly action: "duplicate_skipped"; readonly runId: string | null };

const isUniqueConstraintViolation = (error: { readonly code?: string }) =>
	error.code === "23505";

const reviewOutcomeForProposal = (input: RecordResponderRunProposalInput) => {
	if (input.finalizerAction !== "created_draft") return "not_reviewable";
	return input.draftId ? "pending" : "not_reviewable";
};

export const recordResponderRunProposalInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordResponderRunProposalInput,
): Promise<RecordResponderRunProposalResult> => {
	const totalTokens =
		input.totalTokens ?? (input.inputTokens ?? 0) + (input.outputTokens ?? 0);
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs pending generated types refresh.
	const insertResult = await (admin as any)
		.from("responder_runs")
		.insert({
			workspace_id: input.workspaceId,
			conversation_id: input.conversationId,
			inbound_message_id: input.inboundMessageId,
			agent_id: input.agentId ?? null,
			agent_execution_id: input.agentExecutionId ?? null,
			draft_id: input.draftId ?? null,
			idempotency_key: input.idempotencyKey,
			responder_type: input.responderType,
			trigger_source: input.triggerSource ?? null,
			finalizer_version: input.finalizerVersion,
			responder_output_version: input.responderOutputVersion ?? null,
			agent_version: input.agentVersion ?? null,
			provider: input.provider ?? null,
			model: input.model ?? null,
			config_fingerprint: input.configFingerprint ?? null,
			config_snapshot: (input.configSnapshot ?? {}) as Json,
			run_status: "completed",
			finalizer_action: input.finalizerAction,
			route: input.route ?? null,
			intent: input.intent ?? null,
			confidence: input.confidence ?? null,
			qualification: (input.qualification ?? {}) as Json,
			attribution: (input.attribution ?? {}) as Json,
			policy_decisions: (input.policyDecisions ?? {}) as Json,
			blocked_reasons: input.blockedReasons ?? [],
			handoff_required: input.handoffRequired ?? false,
			handoff_reason: input.handoffReason ?? null,
			safety_reasons: input.safetyReasons ?? [],
			input_tokens: input.inputTokens ?? 0,
			output_tokens: input.outputTokens ?? 0,
			total_tokens: totalTokens,
			cost_usd_micros: input.costUsdMicros ?? 0,
			latency_ms: input.latencyMs ?? null,
			review_outcome: reviewOutcomeForProposal(input),
			metadata: (input.metadata ?? {}) as Json,
			completed_at: new Date().toISOString(),
		})
		.select("id")
		.single();

	if (insertResult.error) {
		if (isUniqueConstraintViolation(insertResult.error)) {
			// biome-ignore lint/suspicious/noExplicitAny: responder_runs pending generated types refresh.
			const existing = await (admin as any)
				.from("responder_runs")
				.select("id")
				.eq("workspace_id", input.workspaceId)
				.eq("idempotency_key", input.idempotencyKey)
				.maybeSingle();
			return {
				action: "duplicate_skipped",
				runId: (existing.data?.id as string | undefined) ?? null,
			};
		}
		throw new Error(
			`responder run: insert proposal: ${insertResult.error.message}`,
		);
	}

	return { action: "created", runId: insertResult.data.id as string };
};

export type ResponderReviewMetrics = {
	readonly period: {
		readonly sinceDays: number;
		readonly from: string;
		readonly to: string;
	};
	readonly summary: {
		readonly totalRuns: number;
		readonly draftCount: number;
		readonly pending: number;
		readonly accepted: number;
		readonly rejected: number;
		readonly expired: number;
		readonly reviewed: number;
		readonly acceptanceRate: number | null;
		readonly handoffCount: number;
		readonly handoffRate: number | null;
		readonly lowConfidenceCount: number;
		readonly lowConfidenceRate: number | null;
		readonly avgConfidence: number | null;
		readonly avgLatencyMs: number | null;
		readonly estimatedCostUsd: number;
	};
	readonly rejectionReasons: readonly {
		readonly reason: string;
		readonly count: number;
	}[];
	readonly safety: {
		readonly blockedBy: readonly {
			readonly reason: string;
			readonly count: number;
		}[];
		readonly handoffReasons: readonly {
			readonly reason: string;
			readonly count: number;
		}[];
	};
	readonly byRoute: readonly {
		readonly route: string;
		readonly total: number;
		readonly accepted: number;
		readonly rejected: number;
		readonly pending: number;
	}[];
	readonly byIntent: readonly {
		readonly intent: string;
		readonly total: number;
		readonly accepted: number;
		readonly rejected: number;
		readonly pending: number;
	}[];
};

const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

const ratio = (numerator: number, denominator: number): number | null =>
	denominator > 0 ? numerator / denominator : null;

const increment = (
	map: Map<string, number>,
	key: string | null | undefined,
) => {
	const normalized = key?.trim() || "(unspecified)";
	map.set(normalized, (map.get(normalized) ?? 0) + 1);
};

const countRows = (map: Map<string, number>) =>
	Array.from(map.entries())
		.map(([reason, count]) => ({ reason, count }))
		.sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

export const getResponderReviewMetricsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options: {
		readonly sinceDays?: number;
		readonly lowConfidenceThreshold?: number;
	} = {},
): Promise<ResponderReviewMetrics> => {
	const sinceDays = Math.round(clamp(options.sinceDays ?? 30, 1, 365));
	const lowConfidenceThreshold = clamp(
		options.lowConfidenceThreshold ?? 0.6,
		0,
		1,
	);
	const to = new Date();
	const from = new Date(to.getTime() - sinceDays * 24 * 60 * 60 * 1000);
	const empty: ResponderReviewMetrics = {
		period: { sinceDays, from: from.toISOString(), to: to.toISOString() },
		summary: {
			totalRuns: 0,
			draftCount: 0,
			pending: 0,
			accepted: 0,
			rejected: 0,
			expired: 0,
			reviewed: 0,
			acceptanceRate: null,
			handoffCount: 0,
			handoffRate: null,
			lowConfidenceCount: 0,
			lowConfidenceRate: null,
			avgConfidence: null,
			avgLatencyMs: null,
			estimatedCostUsd: 0,
		},
		rejectionReasons: [],
		safety: { blockedBy: [], handoffReasons: [] },
		byRoute: [],
		byIntent: [],
	};

	try {
		// biome-ignore lint/suspicious/noExplicitAny: responder_runs pending generated types refresh.
		const { data, error } = await (admin as any)
			.from("responder_runs")
			.select(
				"review_outcome, draft_id, route, intent, confidence, latency_ms, cost_usd_micros, handoff_required, handoff_reason, rejected_reason, blocked_reasons",
			)
			.eq("workspace_id", workspaceId)
			.gte("started_at", from.toISOString())
			.lte("started_at", to.toISOString())
			.limit(50000);
		if (error) return empty;

		const rows = (data ?? []) as Array<{
			review_outcome?: string | null;
			draft_id?: string | null;
			route?: string | null;
			intent?: string | null;
			confidence?: number | string | null;
			latency_ms?: number | null;
			cost_usd_micros?: number | string | null;
			handoff_required?: boolean | null;
			handoff_reason?: string | null;
			rejected_reason?: string | null;
			blocked_reasons?: string[] | null;
		}>;
		if (rows.length === 0) return empty;

		const rejectionReasons = new Map<string, number>();
		const blockedBy = new Map<string, number>();
		const handoffReasons = new Map<string, number>();
		const byRoute = new Map<
			string,
			{ total: number; accepted: number; rejected: number; pending: number }
		>();
		const byIntent = new Map<
			string,
			{ total: number; accepted: number; rejected: number; pending: number }
		>();
		let draftCount = 0;
		let pending = 0;
		let accepted = 0;
		let rejected = 0;
		let expired = 0;
		let handoffCount = 0;
		let lowConfidenceCount = 0;
		let confidenceSum = 0;
		let confidenceCount = 0;
		let latencySum = 0;
		let latencyCount = 0;
		let costUsdMicros = 0;

		for (const row of rows) {
			const outcome = row.review_outcome ?? "not_reviewable";
			if (row.draft_id) draftCount += 1;
			if (outcome === "pending") pending += 1;
			if (outcome === "accepted" || outcome === "accepted_edited")
				accepted += 1;
			if (outcome === "rejected") rejected += 1;
			if (outcome === "expired") expired += 1;
			if (outcome === "rejected")
				increment(rejectionReasons, row.rejected_reason);
			if (row.handoff_required) {
				handoffCount += 1;
				increment(handoffReasons, row.handoff_reason);
			}
			for (const reason of row.blocked_reasons ?? [])
				increment(blockedBy, reason);
			const confidence =
				typeof row.confidence === "string"
					? Number(row.confidence)
					: row.confidence;
			if (typeof confidence === "number" && Number.isFinite(confidence)) {
				confidenceSum += confidence;
				confidenceCount += 1;
				if (confidence < lowConfidenceThreshold) lowConfidenceCount += 1;
			}
			if (typeof row.latency_ms === "number") {
				latencySum += row.latency_ms;
				latencyCount += 1;
			}
			const cost =
				typeof row.cost_usd_micros === "string"
					? Number(row.cost_usd_micros)
					: row.cost_usd_micros;
			if (typeof cost === "number" && Number.isFinite(cost))
				costUsdMicros += cost;

			for (const [map, key] of [
				[byRoute, row.route ?? "unknown"],
				[byIntent, row.intent ?? "unknown"],
			] as const) {
				const item = map.get(key) ?? {
					total: 0,
					accepted: 0,
					rejected: 0,
					pending: 0,
				};
				item.total += 1;
				if (outcome === "accepted" || outcome === "accepted_edited")
					item.accepted += 1;
				if (outcome === "rejected") item.rejected += 1;
				if (outcome === "pending") item.pending += 1;
				map.set(key, item);
			}
		}

		const reviewed = accepted + rejected;
		return {
			...empty,
			summary: {
				totalRuns: rows.length,
				draftCount,
				pending,
				accepted,
				rejected,
				expired,
				reviewed,
				acceptanceRate: ratio(accepted, reviewed),
				handoffCount,
				handoffRate: ratio(handoffCount, rows.length),
				lowConfidenceCount,
				lowConfidenceRate: ratio(lowConfidenceCount, rows.length),
				avgConfidence:
					confidenceCount > 0 ? confidenceSum / confidenceCount : null,
				avgLatencyMs: latencyCount > 0 ? latencySum / latencyCount : null,
				estimatedCostUsd: costUsdMicros / 1_000_000,
			},
			rejectionReasons: countRows(rejectionReasons),
			safety: {
				blockedBy: countRows(blockedBy),
				handoffReasons: countRows(handoffReasons),
			},
			byRoute: Array.from(byRoute.entries()).map(([route, value]) => ({
				route,
				...value,
			})),
			byIntent: Array.from(byIntent.entries()).map(([intent, value]) => ({
				intent,
				...value,
			})),
		};
	} catch {
		return empty;
	}
};
