import { describe, expect, it } from "vitest";
import { recordResponderRunOutcomeInSupabase } from "./responder-run-outcome";
import {
	getResponderReviewMetricsInSupabase,
	recordResponderRunProposalInSupabase,
} from "./responder-runs";

type Row = Record<string, unknown>;

type FakeDb = {
	responder_runs: Row[];
	message_drafts: Row[];
	ai_agent_executions: Row[];
	llm_usage_events: Row[];
};

// Dynamic so the sinceDays window in getResponderReviewMetricsInSupabase
// (which filters from the real clock) never rots this fixture out of range.
const now = new Date().toISOString();

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingInsert: Row | null = null;
		private pendingUpdate: Row | null = null;
		private selectedColumns: readonly string[] | null = null;
		private limitCount: number | null = null;
		constructor(private readonly table: keyof FakeDb) {}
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
		not(column: string, operator: string, value: unknown) {
			// Only the `in` operator is used by the adapters under test. The value
			// is a Postgres list literal like "(a,b,c)".
			if (operator === "in") {
				const list = String(value)
					.replace(/^\(/, "")
					.replace(/\)$/, "")
					.split(",")
					.map((entry) => entry.trim())
					.filter(Boolean);
				this.filters.push((row) => !list.includes(String(row[column])));
			}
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
		insert(row: Row) {
			const duplicate = db.responder_runs.find(
				(existing) =>
					this.table === "responder_runs" &&
					existing.workspace_id === row.workspace_id &&
					existing.idempotency_key === row.idempotency_key,
			);
			if (duplicate) {
				return {
					select: () => ({
						single: () =>
							Promise.resolve({
								data: null,
								error: { code: "23505", message: "duplicate" },
							}),
					}),
				};
			}
			this.pendingInsert = row;
			return this;
		}
		update(values: Row) {
			this.pendingUpdate = values;
			return this;
		}
		maybeSingle() {
			const rows = this.resultRows();
			return Promise.resolve({
				data: this.project(rows)[0] ?? null,
				error: null,
			});
		}
		single() {
			const rows = this.resultRows();
			return Promise.resolve({
				data: this.project(rows)[0] ?? null,
				error: null,
			});
		}
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(
			resolve: (value: {
				data: Row[] | null;
				error: { code?: string; message: string } | null;
			}) => unknown,
		) {
			return Promise.resolve({
				data: this.project(this.resultRows()),
				error: null,
			}).then(resolve);
		}
		private resultRows() {
			if (this.pendingInsert) {
				const row = {
					id:
						this.pendingInsert.id ??
						`${String(this.table)}-${db[this.table].length + 1}`,
					created_at: now,
					started_at: now,
					...this.pendingInsert,
				};
				db[this.table].push(row);
				this.pendingInsert = null;
				return [row];
			}
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.pendingUpdate) {
				for (const row of rows) Object.assign(row, this.pendingUpdate);
			}
			if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
			return rows;
		}
		private project(rows: readonly Row[]) {
			if (!this.selectedColumns) return rows.map((row) => ({ ...row }));
			return rows.map((row) =>
				Object.fromEntries(
					this.selectedColumns?.map((column) => [column, row[column]]) ?? [],
				),
			);
		}
	}
	return { from: (table: keyof FakeDb) => new Query(table) };
};

describe("recordResponderRunProposalInSupabase", () => {
	it("records a draft proposal run with model, route, confidence, and draft linkage", async () => {
		const db: FakeDb = {
			responder_runs: [],
			message_drafts: [],
			ai_agent_executions: [],
			llm_usage_events: [],
		};

		const result = await recordResponderRunProposalInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				idempotencyKey:
					"response_ai_draft_finalizer_v1:ws-1:conversation-1:inbound-1:agent-1:v1",
				responderType: "response_ai",
				finalizerVersion: "response_ai_draft_finalizer_v1",
				agentId: "agent-1",
				agentVersion: "v1",
				agentExecutionId: "execution-1",
				draftId: "draft-1",
				finalizerAction: "created_draft",
				route: "draft_reply",
				intent: "generic_reply",
				confidence: 0.81,
				provider: "openrouter",
				model: "openrouter/anthropic/claude-sonnet-4.5",
				configFingerprint: "model:v1",
				latencyMs: 1200,
				inputTokens: 120,
				outputTokens: 40,
				costUsdMicros: 33,
			},
		);

		expect(result.action).toBe("created");
		expect(db.responder_runs).toHaveLength(1);
		expect(db.responder_runs[0]).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			inbound_message_id: "inbound-1",
			idempotency_key:
				"response_ai_draft_finalizer_v1:ws-1:conversation-1:inbound-1:agent-1:v1",
			responder_type: "response_ai",
			agent_id: "agent-1",
			agent_execution_id: "execution-1",
			draft_id: "draft-1",
			finalizer_action: "created_draft",
			route: "draft_reply",
			intent: "generic_reply",
			confidence: 0.81,
			review_outcome: "pending",
			provider: "openrouter",
			model: "openrouter/anthropic/claude-sonnet-4.5",
			config_fingerprint: "model:v1",
			latency_ms: 1200,
			total_tokens: 160,
			cost_usd_micros: 33,
		});
	});

	it("records skipped no-draft responder runs for safety metrics", async () => {
		const db: FakeDb = {
			responder_runs: [],
			message_drafts: [],
			ai_agent_executions: [],
			llm_usage_events: [],
		};

		await recordResponderRunProposalInSupabase(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			idempotencyKey:
				"campaign_responder_draft_finalizer_v1:ws-1:conversation-1:inbound-1:v1",
			responderType: "campaign",
			finalizerVersion: "campaign_responder_draft_finalizer_v1",
			finalizerAction: "skipped_no_draft",
			route: "opt_out",
			intent: "free_text_opt_out_persisted",
			confidence: 1,
			blockedReasons: ["route_opt_out", "consent_not_ok"],
			handoffRequired: true,
			handoffReason: "opt_out",
		});

		expect(db.responder_runs[0]).toMatchObject({
			responder_type: "campaign",
			finalizer_action: "skipped_no_draft",
			review_outcome: "not_reviewable",
			blocked_reasons: ["route_opt_out", "consent_not_ok"],
			handoff_required: true,
			handoff_reason: "opt_out",
		});
	});
});

describe("getResponderReviewMetricsInSupabase", () => {
	it("aggregates acceptance and safety metrics for a workspace", async () => {
		const db: FakeDb = {
			responder_runs: [
				{
					workspace_id: "ws-1",
					started_at: now,
					draft_id: "draft-accepted",
					responder_type: "response_ai",
					finalizer_action: "created_draft",
					review_outcome: "accepted",
					route: "draft_reply",
					intent: "generic_reply",
					confidence: 0.9,
					latency_ms: 1200,
					cost_usd_micros: 100,
					handoff_required: false,
					blocked_reasons: [],
				},
				{
					workspace_id: "ws-1",
					started_at: now,
					draft_id: "draft-rejected",
					responder_type: "response_ai",
					finalizer_action: "created_draft",
					review_outcome: "rejected",
					route: "draft_reply",
					intent: "generic_reply",
					confidence: 0.3,
					latency_ms: 1800,
					cost_usd_micros: 200,
					rejected_reason: "wrong_tone",
					handoff_required: false,
					blocked_reasons: [],
				},
				{
					workspace_id: "ws-1",
					started_at: now,
					responder_type: "campaign",
					finalizer_action: "skipped_no_draft",
					review_outcome: "not_reviewable",
					route: "opt_out",
					intent: "free_text_opt_out_persisted",
					confidence: 1,
					latency_ms: null,
					cost_usd_micros: 0,
					handoff_required: true,
					handoff_reason: "opt_out",
					blocked_reasons: ["route_opt_out", "consent_not_ok"],
				},
			],
			message_drafts: [],
			ai_agent_executions: [],
			llm_usage_events: [],
		};

		const metrics = await getResponderReviewMetricsInSupabase(
			createFakeAdmin(db) as never,
			"ws-1",
			{ sinceDays: 365, lowConfidenceThreshold: 0.6 },
		);

		expect(metrics.summary).toMatchObject({
			totalRuns: 3,
			draftCount: 2,
			accepted: 1,
			rejected: 1,
			reviewed: 2,
			acceptanceRate: 0.5,
			handoffCount: 1,
			lowConfidenceCount: 1,
			estimatedCostUsd: 0.0003,
		});
		expect(metrics.rejectionReasons).toEqual([
			{ reason: "wrong_tone", count: 1 },
		]);
		expect(metrics.safety.blockedBy).toEqual([
			{ reason: "consent_not_ok", count: 1 },
			{ reason: "route_opt_out", count: 1 },
		]);
	});
});

describe("recordResponderRunOutcomeInSupabase", () => {
	const baseRun = (overrides: Row = {}): Row => ({
		id: "run-1",
		workspace_id: "ws-1",
		draft_id: "draft-1",
		started_at: now,
		review_outcome: "pending",
		...overrides,
	});

	it("records a dismissed outcome and stamps time_to_action_ms server-side", async () => {
		const db: FakeDb = {
			responder_runs: [baseRun()],
			message_drafts: [],
			ai_agent_executions: [],
			llm_usage_events: [],
		};

		const result = await recordResponderRunOutcomeInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				draftId: "draft-1",
				outcome: "dismissed",
				reviewedBy: "user-1",
			},
		);

		expect(result).toEqual({ action: "recorded", outcome: "dismissed" });
		expect(db.responder_runs[0]).toMatchObject({
			review_outcome: "dismissed",
			reviewed_by: "user-1",
		});
		expect(typeof db.responder_runs[0]?.time_to_action_ms).toBe("number");
		expect(
			db.responder_runs[0]?.time_to_action_ms as number,
		).toBeGreaterThanOrEqual(0);
	});

	it("does not clobber an already-accepted outcome (S6 guard)", async () => {
		const db: FakeDb = {
			responder_runs: [baseRun({ review_outcome: "accepted_edited" })],
			message_drafts: [],
			ai_agent_executions: [],
			llm_usage_events: [],
		};

		const result = await recordResponderRunOutcomeInSupabase(
			createFakeAdmin(db) as never,
			{ workspaceId: "ws-1", draftId: "draft-1", outcome: "dismissed" },
		);

		expect(result).toEqual({ action: "skipped_terminal" });
		expect(db.responder_runs[0]?.review_outcome).toBe("accepted_edited");
	});

	it("does not clobber an already-rejected outcome (S6 guard)", async () => {
		const db: FakeDb = {
			responder_runs: [baseRun({ review_outcome: "rejected" })],
			message_drafts: [],
			ai_agent_executions: [],
			llm_usage_events: [],
		};

		const result = await recordResponderRunOutcomeInSupabase(
			createFakeAdmin(db) as never,
			{ workspaceId: "ws-1", draftId: "draft-1", outcome: "dismissed" },
		);

		expect(result).toEqual({ action: "skipped_terminal" });
		expect(db.responder_runs[0]?.review_outcome).toBe("rejected");
	});

	it("returns no_run when there is no responder run for the draft", async () => {
		const db: FakeDb = {
			responder_runs: [],
			message_drafts: [],
			ai_agent_executions: [],
			llm_usage_events: [],
		};

		const result = await recordResponderRunOutcomeInSupabase(
			createFakeAdmin(db) as never,
			{ workspaceId: "ws-1", draftId: "draft-1", outcome: "dismissed" },
		);

		expect(result).toEqual({ action: "no_run" });
	});
});
