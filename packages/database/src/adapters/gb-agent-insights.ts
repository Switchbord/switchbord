import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

/**
 * BORD-741: GB-Agent rollout + refinement analytics surface.
 *
 * Read-only aggregation over `responder_runs` (the GB-Agent / Response AI
 * draft-run telemetry table). Surfaces rollout + refinement signal so operators
 * can see GB-Agent usage WITHOUT any cost-control gate — usage is just visible
 * and the rollups are exportable.
 *
 * Source columns (see migrations 20260510030000_responder_runs.sql and the
 * Slice-4 telemetry migrations 20260531010000 / 20260531020000):
 *   - review_outcome: accepted | accepted_edited | rejected | dismissed |
 *       expired | timeout | failed | blocked | handoff | pending | not_reviewable
 *   - run_status: started | completed | failed
 *   - edited / edit_distance / edit_distance_ratio: refinement signal
 *   - time_to_action_ms: server-side time-to-send/decision
 *   - agent_id / agent_version: operator/agent correlation keys for GBCA
 *   - responder_type: 'response_ai' | 'campaign' (the "mode")
 *   - model / route / intent: additional correlation keys
 *
 * Outcome vocabulary mapping (BORD-741 acceptance):
 *   sent_unmodified -> review_outcome === 'accepted'
 *   sent_modified   -> review_outcome === 'accepted_edited'
 *   rejected        -> review_outcome === 'rejected'
 *   abandoned       -> review_outcome IN ('dismissed', 'expired')
 *   timeout         -> review_outcome === 'timeout'
 *   failed          -> review_outcome === 'failed' OR run_status === 'failed'
 *
 * Multi-tenant: ALWAYS workspace-scoped via the `workspace_id = :workspaceId`
 * filter. Callers pass a service-role admin client; the RLS contract is the
 * same as the sibling `getResponderReviewMetricsInSupabase` rollup (the route
 * resolves the workspace from the operator session, never from the client).
 */

export type GbAgentOutcome =
	| "sent_unmodified"
	| "sent_modified"
	| "rejected"
	| "abandoned"
	| "timeout"
	| "failed";

type GroupAggregate = {
	readonly requests: number;
	readonly completions: number;
	readonly timeouts: number;
	readonly failures: number;
	readonly sentUnmodified: number;
	readonly sentModified: number;
	readonly rejected: number;
	readonly abandoned: number;
};

export type GbAgentInsightsMetrics = {
	readonly period: {
		readonly sinceDays: number;
		readonly from: string;
		readonly to: string;
	};
	readonly summary: {
		readonly requests: number;
		readonly completions: number;
		readonly timeouts: number;
		readonly failures: number;
		readonly completionRate: number | null;
		readonly timeoutRate: number | null;
		readonly failureRate: number | null;
	};
	readonly outcomes: {
		readonly sentUnmodified: number;
		readonly sentModified: number;
		readonly rejected: number;
		readonly abandoned: number;
		readonly timeout: number;
		readonly failed: number;
		/** sent_modified / (sent_unmodified + sent_modified) */
		readonly modificationRate: number | null;
		/** rejected / requests */
		readonly rejectionRate: number | null;
	};
	readonly editDistance: {
		/** Edit distance distribution buckets for sent_modified drafts. */
		readonly buckets: readonly {
			readonly label: string;
			readonly minRatio: number;
			readonly maxRatio: number | null;
			readonly count: number;
		}[];
		readonly avgRatio: number | null;
		readonly editedCount: number;
	};
	readonly timeToSendMs: {
		readonly p50: number | null;
		readonly p90: number | null;
		readonly p99: number | null;
		readonly avg: number | null;
		readonly count: number;
	};
	readonly byOperator: readonly ({
		readonly operator: string;
	} & GroupAggregate)[];
	readonly byMode: readonly ({
		readonly mode: string;
	} & GroupAggregate)[];
	readonly byWorkspace: readonly ({
		readonly workspace: string;
	} & GroupAggregate)[];
};

const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

const ratio = (numerator: number, denominator: number): number | null =>
	denominator > 0 ? numerator / denominator : null;

// Edit-distance ratio buckets (fraction of chars changed) for sent_modified.
const EDIT_DISTANCE_BUCKETS: readonly {
	label: string;
	minRatio: number;
	maxRatio: number | null;
}[] = [
	{ label: "0-10%", minRatio: 0, maxRatio: 0.1 },
	{ label: "10-25%", minRatio: 0.1, maxRatio: 0.25 },
	{ label: "25-50%", minRatio: 0.25, maxRatio: 0.5 },
	{ label: "50-75%", minRatio: 0.5, maxRatio: 0.75 },
	{ label: "75%+", minRatio: 0.75, maxRatio: null },
];

const bucketForRatio = (value: number): number => {
	for (let i = 0; i < EDIT_DISTANCE_BUCKETS.length; i += 1) {
		const bucket = EDIT_DISTANCE_BUCKETS[i];
		if (
			value >= bucket.minRatio &&
			(bucket.maxRatio === null || value < bucket.maxRatio)
		) {
			return i;
		}
	}
	return EDIT_DISTANCE_BUCKETS.length - 1;
};

// Nearest-rank percentile over a pre-sorted ascending array.
const percentile = (sorted: readonly number[], p: number): number | null => {
	if (sorted.length === 0) return null;
	const rank = Math.ceil((p / 100) * sorted.length);
	const index = clamp(rank - 1, 0, sorted.length - 1);
	return sorted[index] ?? null;
};

const emptyGroup = (): {
	requests: number;
	completions: number;
	timeouts: number;
	failures: number;
	sentUnmodified: number;
	sentModified: number;
	rejected: number;
	abandoned: number;
} => ({
	requests: 0,
	completions: 0,
	timeouts: 0,
	failures: 0,
	sentUnmodified: 0,
	sentModified: 0,
	rejected: 0,
	abandoned: 0,
});

const numericOrNull = (value: number | string | null | undefined) => {
	if (value === null || value === undefined) return null;
	const parsed = typeof value === "string" ? Number(value) : value;
	return Number.isFinite(parsed) ? parsed : null;
};

const outcomeFor = (row: {
	review_outcome?: string | null;
	run_status?: string | null;
}): GbAgentOutcome | null => {
	const outcome = row.review_outcome ?? null;
	if (outcome === "accepted") return "sent_unmodified";
	if (outcome === "accepted_edited") return "sent_modified";
	if (outcome === "rejected") return "rejected";
	if (outcome === "dismissed" || outcome === "expired") return "abandoned";
	if (outcome === "timeout") return "timeout";
	if (outcome === "failed" || row.run_status === "failed") return "failed";
	return null;
};

export const getGbAgentInsightsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options: {
		readonly sinceDays?: number;
		readonly fromIso?: string;
		readonly toIso?: string;
	} = {},
): Promise<GbAgentInsightsMetrics> => {
	const sinceDays = Math.round(clamp(options.sinceDays ?? 30, 1, 365));
	const to = options.toIso ? new Date(options.toIso) : new Date();
	const from = options.fromIso
		? new Date(options.fromIso)
		: new Date(to.getTime() - sinceDays * 24 * 60 * 60 * 1000);

	const buckets = EDIT_DISTANCE_BUCKETS.map((bucket) => ({
		...bucket,
		count: 0,
	}));

	const empty: GbAgentInsightsMetrics = {
		period: { sinceDays, from: from.toISOString(), to: to.toISOString() },
		summary: {
			requests: 0,
			completions: 0,
			timeouts: 0,
			failures: 0,
			completionRate: null,
			timeoutRate: null,
			failureRate: null,
		},
		outcomes: {
			sentUnmodified: 0,
			sentModified: 0,
			rejected: 0,
			abandoned: 0,
			timeout: 0,
			failed: 0,
			modificationRate: null,
			rejectionRate: null,
		},
		editDistance: { buckets, avgRatio: null, editedCount: 0 },
		timeToSendMs: { p50: null, p90: null, p99: null, avg: null, count: 0 },
		byOperator: [],
		byMode: [],
		byWorkspace: [],
	};

	try {
		// biome-ignore lint/suspicious/noExplicitAny: responder_runs telemetry columns pending generated types refresh.
		const { data, error } = await (admin as any)
			.from("responder_runs")
			.select(
				"review_outcome, run_status, responder_type, agent_id, agent_version, model, workspace_id, edited, edit_distance_ratio, time_to_action_ms",
			)
			.eq("workspace_id", workspaceId)
			.gte("started_at", from.toISOString())
			.lte("started_at", to.toISOString())
			.limit(50000);
		if (error) return empty;

		const rows = (data ?? []) as Array<{
			review_outcome?: string | null;
			run_status?: string | null;
			responder_type?: string | null;
			agent_id?: string | null;
			agent_version?: string | null;
			model?: string | null;
			workspace_id?: string | null;
			edited?: boolean | null;
			edit_distance_ratio?: number | string | null;
			time_to_action_ms?: number | string | null;
		}>;
		if (rows.length === 0) return empty;

		let requests = 0;
		let completions = 0;
		let timeouts = 0;
		let failures = 0;
		let sentUnmodified = 0;
		let sentModified = 0;
		let rejected = 0;
		let abandoned = 0;
		let editRatioSum = 0;
		let editedCount = 0;
		const timeToSend: number[] = [];

		const byOperator = new Map<string, ReturnType<typeof emptyGroup>>();
		const byMode = new Map<string, ReturnType<typeof emptyGroup>>();
		const byWorkspace = new Map<string, ReturnType<typeof emptyGroup>>();

		const bump = (
			map: Map<string, ReturnType<typeof emptyGroup>>,
			key: string,
			outcome: GbAgentOutcome | null,
		) => {
			const item = map.get(key) ?? emptyGroup();
			item.requests += 1;
			if (outcome === "sent_unmodified") {
				item.completions += 1;
				item.sentUnmodified += 1;
			} else if (outcome === "sent_modified") {
				item.completions += 1;
				item.sentModified += 1;
			} else if (outcome === "rejected") {
				item.rejected += 1;
			} else if (outcome === "abandoned") {
				item.abandoned += 1;
			} else if (outcome === "timeout") {
				item.timeouts += 1;
			} else if (outcome === "failed") {
				item.failures += 1;
			}
			map.set(key, item);
		};

		for (const row of rows) {
			requests += 1;
			const outcome = outcomeFor(row);
			if (outcome === "sent_unmodified") {
				completions += 1;
				sentUnmodified += 1;
			} else if (outcome === "sent_modified") {
				completions += 1;
				sentModified += 1;
			} else if (outcome === "rejected") {
				rejected += 1;
			} else if (outcome === "abandoned") {
				abandoned += 1;
			} else if (outcome === "timeout") {
				timeouts += 1;
			} else if (outcome === "failed") {
				failures += 1;
			}

			// Edit-distance distribution: only edited/sent_modified drafts carry a
			// meaningful refinement ratio.
			const editRatio = numericOrNull(row.edit_distance_ratio);
			if (
				(row.edited === true || outcome === "sent_modified") &&
				editRatio !== null
			) {
				editedCount += 1;
				editRatioSum += editRatio;
				const idx = bucketForRatio(editRatio);
				const bucket = buckets[idx];
				if (bucket) bucket.count += 1;
			}

			const tta = numericOrNull(row.time_to_action_ms);
			if (tta !== null && tta >= 0) timeToSend.push(tta);

			bump(byOperator, row.agent_id?.trim() || "(unattributed)", outcome);
			bump(byMode, row.responder_type?.trim() || "(unknown)", outcome);
			bump(byWorkspace, row.workspace_id?.trim() || workspaceId, outcome);
		}

		timeToSend.sort((a, b) => a - b);
		const ttaAvg =
			timeToSend.length > 0
				? timeToSend.reduce((acc, value) => acc + value, 0) / timeToSend.length
				: null;

		const groupRows = <K extends string>(
			map: Map<string, ReturnType<typeof emptyGroup>>,
			keyName: K,
		) =>
			Array.from(map.entries())
				.map(([key, value]) => ({ [keyName]: key, ...value }))
				.sort((a, b) => b.requests - a.requests) as never;

		return {
			period: empty.period,
			summary: {
				requests,
				completions,
				timeouts,
				failures,
				completionRate: ratio(completions, requests),
				timeoutRate: ratio(timeouts, requests),
				failureRate: ratio(failures, requests),
			},
			outcomes: {
				sentUnmodified,
				sentModified,
				rejected,
				abandoned,
				timeout: timeouts,
				failed: failures,
				modificationRate: ratio(sentModified, sentUnmodified + sentModified),
				rejectionRate: ratio(rejected, requests),
			},
			editDistance: {
				buckets,
				avgRatio: editedCount > 0 ? editRatioSum / editedCount : null,
				editedCount,
			},
			timeToSendMs: {
				p50: percentile(timeToSend, 50),
				p90: percentile(timeToSend, 90),
				p99: percentile(timeToSend, 99),
				avg: ttaAvg,
				count: timeToSend.length,
			},
			byOperator: groupRows(byOperator, "operator"),
			byMode: groupRows(byMode, "mode"),
			byWorkspace: groupRows(byWorkspace, "workspace"),
		};
	} catch {
		return empty;
	}
};
