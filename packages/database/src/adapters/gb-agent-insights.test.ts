import { describe, expect, it } from "vitest";
import { getGbAgentInsightsFromSupabase } from "./gb-agent-insights";

type Row = Record<string, unknown>;

// Dynamic clock so the sinceDays window in getGbAgentInsightsFromSupabase never
// rots this fixture out of range.
const now = new Date().toISOString();

// Minimal fake Supabase query builder: supports select(columns)/eq/gte/lte/limit
// and an awaitable `then` returning the filtered, projected rows. Mirrors the
// harness used by responder-runs.test.ts.
const createFakeAdmin = (rows: Row[]) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private selectedColumns: readonly string[] | null = null;
		private limitCount: number | null = null;
		select(clause = "*") {
			if (clause !== "*") {
				this.selectedColumns = clause
					.split(",")
					.map((column) => column.trim())
					.filter(Boolean);
			}
			return this;
		}
		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}
		gte(column: string, value: unknown) {
			this.filters.push(
				(row) => String(row[column] ?? "") >= String(value ?? ""),
			);
			return this;
		}
		lte(column: string, value: unknown) {
			this.filters.push(
				(row) => String(row[column] ?? "") <= String(value ?? ""),
			);
			return this;
		}
		limit(count: number) {
			this.limitCount = count;
			return this;
		}
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			let result = rows.filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.limitCount !== null) result = result.slice(0, this.limitCount);
			const projected = this.selectedColumns
				? result.map((row) =>
						Object.fromEntries(
							this.selectedColumns?.map((column) => [column, row[column]]) ??
								[],
						),
					)
				: result.map((row) => ({ ...row }));
			return Promise.resolve({ data: projected, error: null }).then(resolve);
		}
	}
	return { from: (_table: string) => new Query() };
};

const baseRow = (overrides: Row): Row => ({
	workspace_id: "ws-1",
	started_at: now,
	run_status: "completed",
	responder_type: "response_ai",
	agent_id: "agent-1",
	agent_version: "v1",
	model: "openrouter/anthropic/claude",
	edited: false,
	edit_distance_ratio: null,
	time_to_action_ms: null,
	...overrides,
});

describe("getGbAgentInsightsFromSupabase", () => {
	it("rolls up requests/outcomes/edit-distance/time-to-send grouped by operator and mode", async () => {
		const rows: Row[] = [
			baseRow({
				review_outcome: "accepted",
				time_to_action_ms: 1000,
			}),
			baseRow({
				review_outcome: "accepted_edited",
				edited: true,
				edit_distance_ratio: 0.05,
				time_to_action_ms: 2000,
			}),
			baseRow({
				review_outcome: "accepted_edited",
				edited: true,
				edit_distance_ratio: 0.6,
				time_to_action_ms: 9000,
			}),
			baseRow({
				review_outcome: "rejected",
				agent_id: "agent-2",
				time_to_action_ms: 500,
			}),
			baseRow({
				review_outcome: "dismissed",
				agent_id: "agent-2",
			}),
			baseRow({ review_outcome: "expired" }),
			baseRow({ review_outcome: "timeout" }),
			baseRow({
				review_outcome: "failed",
				responder_type: "campaign",
			}),
			// run_status failed with a non-failed review_outcome still counts failed.
			baseRow({ review_outcome: "pending", run_status: "failed" }),
			// A different workspace must be excluded by the eq filter.
			baseRow({ workspace_id: "ws-2", review_outcome: "accepted" }),
		];

		const metrics = await getGbAgentInsightsFromSupabase(
			createFakeAdmin(rows) as never,
			"ws-1",
			{ sinceDays: 365 },
		);

		// 9 ws-1 rows; ws-2 row excluded.
		expect(metrics.summary).toMatchObject({
			requests: 9,
			completions: 3, // accepted + 2 accepted_edited
			timeouts: 1,
			failures: 2, // failed + run_status failed
		});

		expect(metrics.outcomes).toMatchObject({
			sentUnmodified: 1,
			sentModified: 2,
			rejected: 1,
			abandoned: 2, // dismissed + expired
			timeout: 1,
			failed: 2,
		});
		// 2 of 3 sent were modified.
		expect(metrics.outcomes.modificationRate).toBeCloseTo(2 / 3, 5);

		// Edit-distance distribution: ratio 0.05 -> "0-10%", 0.6 -> "50-75%".
		expect(metrics.editDistance.editedCount).toBe(2);
		const byLabel = Object.fromEntries(
			metrics.editDistance.buckets.map((b) => [b.label, b.count]),
		);
		expect(byLabel["0-10%"]).toBe(1);
		expect(byLabel["50-75%"]).toBe(1);
		expect(metrics.editDistance.avgRatio).toBeCloseTo((0.05 + 0.6) / 2, 5);

		// Time-to-send percentiles over [500, 1000, 2000, 9000] sorted.
		expect(metrics.timeToSendMs.count).toBe(4);
		expect(metrics.timeToSendMs.p50).toBe(1000);
		expect(metrics.timeToSendMs.p90).toBe(9000);

		// Grouping by operator: agent-2 saw a rejected + a dismissed (abandoned).
		const agent2 = metrics.byOperator.find((g) => g.operator === "agent-2");
		expect(agent2).toMatchObject({ requests: 2, rejected: 1, abandoned: 1 });

		// Grouping by mode: a single campaign run that failed.
		const campaign = metrics.byMode.find((g) => g.mode === "campaign");
		expect(campaign).toMatchObject({ requests: 1, failures: 1 });

		// Workspace rollup is scoped to ws-1 only.
		expect(metrics.byWorkspace).toHaveLength(1);
		expect(metrics.byWorkspace[0]).toMatchObject({
			workspace: "ws-1",
			requests: 9,
		});
	});

	it("returns an empty rollup for a workspace with no runs", async () => {
		const metrics = await getGbAgentInsightsFromSupabase(
			createFakeAdmin([]) as never,
			"ws-1",
		);
		expect(metrics.summary.requests).toBe(0);
		expect(metrics.summary.completionRate).toBeNull();
		expect(metrics.byOperator).toEqual([]);
		expect(metrics.editDistance.buckets.every((b) => b.count === 0)).toBe(true);
	});
});
