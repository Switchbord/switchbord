import { describe, expect, it } from "vitest";
import { runResponseAiDraftFinalizerInSupabase } from "./response-ai-drafts";

type Row = Record<string, unknown>;

type FakeDb = { message_drafts: Row[]; responder_runs: Row[] };

const validOutput = {
	version: "responder_output_v1",
	route: "draft_reply",
	intent: "generic_reply",
	confidence: 0.81,
	replyDraft: "Certo, ti aiuto volentieri.",
	qualification: {
		status: "unknown",
		interestLevel: "medium",
		bookingStatus: "unknown",
		requestedFollowUp: true,
		reasons: ["customer asked a question"],
	},
	handoff: { required: false, reason: "none" },
	evidenceRefs: [{ type: "message", id: "message-1" }],
} as const;

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingInsert: Row | null = null;
		private selectedColumns: readonly string[] | null = null;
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
		insert(row: Row) {
			const duplicate = db[this.table].find(
				(existing) =>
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
		maybeSingle() {
			return Promise.resolve({
				data: this.project(this.rows())[0] ?? null,
				error: null,
			});
		}
		single() {
			if (this.pendingInsert) {
				const row = {
					id:
						this.pendingInsert.id ??
						`${String(this.table)}-${db[this.table].length + 1}`,
					...this.pendingInsert,
				};
				db[this.table].push(row);
				this.pendingInsert = null;
				return Promise.resolve({ data: this.project([row])[0], error: null });
			}
			return Promise.resolve({
				data: this.project(this.rows())[0] ?? null,
				error: null,
			});
		}
		private rows() {
			return db[this.table].filter((row) => this.filters.every((f) => f(row)));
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

describe("runResponseAiDraftFinalizerInSupabase", () => {
	it("creates a first-class idempotent generic Response AI draft", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const result = await runResponseAiDraftFinalizerInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				agentId: "agent-1",
				agentVersion: "agent:v1",
				executionId: "execution-1",
				triggerSource: "webhook.inbound",
				originalMode: "auto_send",
				responderOutput: validOutput,
			},
		);

		expect(result.action).toBe("created_draft");
		expect(db.message_drafts).toHaveLength(1);
		expect(db.message_drafts[0]).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			agent_id: "agent-1",
			content: "Certo, ti aiuto volentieri.",
			status: "pending",
			inbound_message_id: "message-1",
			agent_execution_id: "execution-1",
			route: "draft_reply",
			intent: "generic_reply",
			confidence: 0.81,
			handoff_reason: null,
		});
		expect(db.message_drafts[0].idempotency_key).toBe(result.idempotencyKey);
		expect(db.message_drafts[0].metadata).toMatchObject({
			finalizerVersion: "response_ai_draft_finalizer_v1",
			responderOutput: { route: "draft_reply" },
			policyDecisions: { draftOnly: true, externalSendQueued: false },
		});
		expect(db.responder_runs).toHaveLength(1);
		expect(db.responder_runs[0]).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			inbound_message_id: "message-1",
			draft_id: result.draftId,
			responder_type: "response_ai",
			finalizer_action: "created_draft",
			review_outcome: "pending",
			agent_execution_id: "execution-1",
			route: "draft_reply",
			intent: "generic_reply",
		});
	});

	it("is idempotent for duplicate generic Response AI draft runs", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const admin = createFakeAdmin(db) as never;
		const input = {
			workspaceId: "ws-1",
			conversationId: "conversation-1",
			inboundMessageId: "message-1",
			agentId: "agent-1",
			agentVersion: "agent:v1",
			responderOutput: validOutput,
		};

		const first = await runResponseAiDraftFinalizerInSupabase(admin, input);
		const second = await runResponseAiDraftFinalizerInSupabase(admin, input);

		expect(first.action).toBe("created_draft");
		expect(second.action).toBe("duplicate_skipped");
		expect(second.draftId).toBe(first.draftId);
		expect(db.message_drafts).toHaveLength(1);
	});

	it("skips non-draft routes without inserting message_drafts", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const noReply = {
			...validOutput,
			route: "no_reply",
			intent: "customer_acknowledged",
			replyDraft: undefined,
			handoff: { required: false, reason: "none" },
		};

		const result = await runResponseAiDraftFinalizerInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				responderOutput: noReply,
			},
		);

		expect(result.action).toBe("skipped_no_draft");
		expect(result.blockedBy).toContain("route_no_reply");
		expect(db.message_drafts).toEqual([]);
		expect(db.responder_runs).toHaveLength(1);
		expect(db.responder_runs[0]).toMatchObject({
			responder_type: "response_ai",
			finalizer_action: "skipped_no_draft",
			review_outcome: "not_reviewable",
			route: "no_reply",
			blocked_reasons: ["route_no_reply", "missing_reply_draft"],
		});
	});
});
