import { describe, expect, it } from "vitest";
import {
	recordConnectorDraftRunFailureInSupabase,
	recordConnectorDraftRunInSupabase,
} from "./connector-draft-runs";

type Row = Record<string, unknown>;
type FakeDb = { message_drafts: Row[]; responder_runs: Row[] };

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const validResponse = {
	version: "connector_draft_run_response_v1",
	connectorId: "gb-customer-agent",
	runId: "gb-run-1",
	status: "draft_created",
	draft: {
		body: "Certo Maria, preparo una proposta per luglio in Calabria.",
		language: "it",
		safeToAutoSend: false,
		requiresHumanApproval: true,
	},
	evidence: [
		{
			type: "message",
			id: "message-1",
			quote: "preventivo per luglio in Calabria",
		},
	],
	proposedActions: [
		{
			type: "tag_conversation",
			label: "needs-quote",
			requiresHumanApproval: true,
		},
	],
} as const;

const checkoutLinkUrl =
	"https://www.gbviaggi.it/book/porto-rhoca-12-19-7-26-2ad";
const checkoutLinkResponse = {
	...validResponse,
	runId: "gb-run-checkout-link",
	draft: {
		...validResponse.draft,
		body: `Perfetto, per il Villaggio Porto Rhoca dal 12-19 luglio per 2 adulti ti lascio qui il link:\n${checkoutLinkUrl}\n\nSe vuoi puoi vedere tutto da lì, oppure resto qui e ti aiuto io su WhatsApp 😊`,
	},
	evidence: [
		...validResponse.evidence,
		{
			type: "external_reference",
			id: "checkout_link:porto-rhoca-12-19-7-26-2ad",
			url: checkoutLinkUrl,
			quote:
				"Checkout link for Villaggio Porto Rhoca, 2026-07-12 to 2026-07-19, 2 adults.",
		},
	],
} as const;

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingInsert: Row | null = null;
		private pendingUpdate: Row | null = null;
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
		neq(column: string, value: unknown) {
			this.filters.push((row) => row[column] !== value);
			return this;
		}
		update(patch: Row) {
			this.pendingUpdate = patch;
			return this;
		}
		insert(row: Row) {
			if (
				this.table === "responder_runs" &&
				typeof row.agent_execution_id === "string" &&
				!UUID_RE.test(row.agent_execution_id)
			) {
				return {
					select: () => ({
						single: () =>
							Promise.resolve({
								data: null,
								error: { code: "22P02", message: "invalid uuid" },
							}),
					}),
				};
			}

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

			// BORD-944 Defect A: faithfully model the partial unique index
			// `ux_message_drafts_one_pending_per_conversation` — reject a NEW pending
			// draft when this conversation already has a pending one, surfacing the
			// index name in the error message (as PostgREST does).
			if (
				this.table === "message_drafts" &&
				row.status === "pending" &&
				db.message_drafts.some(
					(existing) =>
						existing.conversation_id === row.conversation_id &&
						existing.status === "pending",
				)
			) {
				return {
					select: () => ({
						single: () =>
							Promise.resolve({
								data: null,
								error: {
									code: "23505",
									message:
										'duplicate key value violates unique constraint "ux_message_drafts_one_pending_per_conversation"',
								},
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
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
		then<TResult1, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[];
						error: null;
						count: number;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		): Promise<TResult1 | TResult2> {
			const matching = this.rows();
			if (this.pendingUpdate) {
				for (const row of matching) Object.assign(row, this.pendingUpdate);
				this.pendingUpdate = null;
			}
			return Promise.resolve({
				data: this.project(matching),
				error: null,
				count: matching.length,
			}).then(onfulfilled, onrejected);
		}
	}
	return { from: (table: keyof FakeDb) => new Query(table) };
};

describe("recordConnectorDraftRunInSupabase", () => {
	it("persists a gb-agent connector draft without queuing external side effects", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-1",
				connectorVersion: "draft-run:v1",
				response: validResponse,
				latencyMs: 1200,
			},
		);

		expect(result.action).toBe("created_draft");
		expect(db.message_drafts).toHaveLength(1);
		expect(db.message_drafts[0]).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			source: "ai_agent",
			content: "Certo Maria, preparo una proposta per luglio in Calabria.",
			status: "pending",
			inbound_message_id: "message-1",
			agent_execution_id: null,
			route: "draft_reply",
			intent: "connector.gb-customer-agent.draft_created",
			handoff_reason: null,
		});
		expect(db.message_drafts[0].idempotency_key).toBe(result.idempotencyKey);
		expect(db.message_drafts[0].metadata).toMatchObject({
			finalizerVersion: "connector_draft_run_finalizer_v1",
			connector: {
				id: "gb-customer-agent",
				runId: "gb-run-1",
			},
			policyDecisions: {
				draftOnly: true,
				externalSendQueued: false,
			},
			evidence: [{ type: "message", id: "message-1" }],
		});
		expect(db.responder_runs).toHaveLength(1);
		expect(db.responder_runs[0]).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			inbound_message_id: "message-1",
			agent_execution_id: null,
			draft_id: result.draftId,
			responder_type: "response_ai",
			finalizer_action: "created_draft",
			review_outcome: "pending",
			route: "draft_reply",
			intent: "connector.gb-customer-agent.draft_created",
			blocked_reasons: [],
		});
	});

	it("persists URL-bearing checkout drafts in content and operator-only evidence metadata", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-checkout-link",
				connectorVersion: "draft-run:v1",
				response: checkoutLinkResponse,
				latencyMs: 900,
			},
		);

		expect(result.action).toBe("created_draft");
		expect(result.route).toBe("draft_reply");
		expect(db.message_drafts).toHaveLength(1);
		expect(db.message_drafts[0]).toMatchObject({
			content: expect.stringContaining(checkoutLinkUrl),
			route: "draft_reply",
			status: "pending",
		});
		expect(db.message_drafts[0].metadata).toMatchObject({
			draft: { body: expect.stringContaining(checkoutLinkUrl) },
			evidence: expect.arrayContaining([
				expect.objectContaining({
					type: "external_reference",
					id: "checkout_link:porto-rhoca-12-19-7-26-2ad",
					url: checkoutLinkUrl,
				}),
			]),
			policyDecisions: {
				draftOnly: true,
				externalSendQueued: false,
				requiresHumanApproval: true,
				blockedBy: [],
				idempotency: "unique_index",
			},
		});
		expect(JSON.stringify(db.message_drafts[0].metadata)).not.toContain(
			"sourceRowPlan",
		);
		expect(db.responder_runs).toHaveLength(1);
		expect(db.responder_runs[0]).toMatchObject({
			draft_id: result.draftId,
			finalizer_action: "created_draft",
			review_outcome: "pending",
			route: "draft_reply",
			blocked_reasons: [],
		});
	});

	it("deduplicates connector draft runs by workspace, connector, conversation, message, and run id", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const admin = createFakeAdmin(db) as never;
		const input = {
			workspaceId: "ws-1",
			conversationId: "conversation-1",
			inboundMessageId: "message-1",
			connectorId: "gb-customer-agent",
			connectorRunId: "gb-run-1",
			response: validResponse,
		};

		const first = await recordConnectorDraftRunInSupabase(admin, input);
		const second = await recordConnectorDraftRunInSupabase(admin, input);

		expect(first.action).toBe("created_draft");
		expect(second.action).toBe("duplicate_skipped");
		expect(second.draftId).toBe(first.draftId);
		expect(db.message_drafts).toHaveLength(1);
	});

	it("BORD-944 Defect A: race-resolves a concurrent pending draft (partial unique index) so only the newest pending survives", async () => {
		// Simulate the parallel-worker race: a DIFFERENT worker lane already landed
		// a pending draft for this conversation (from an earlier inbound). The new
		// finalizer's INSERT hits the ux_message_drafts_one_pending_per_conversation
		// unique index. The adapter must expire the prior pending row and retry so
		// the NEWEST draft wins and exactly ONE pending row remains.
		const db: FakeDb = {
			message_drafts: [
				{
					id: "prior-pending",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					status: "pending",
					route: "human_review",
					idempotency_key: "prior-key",
					proposed_at: "2026-07-14T08:00:00.000Z",
					metadata: {},
				},
			],
			responder_runs: [],
		};

		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-2",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-race",
				connectorVersion: "draft-run:v1",
				response: { ...validResponse, runId: "gb-run-race" },
			},
		);

		expect(result.action).toBe("created_draft");
		// Prior pending draft expired by the race-resolve supersede.
		const prior = db.message_drafts.find((r) => r.id === "prior-pending");
		expect(prior?.status).toBe("expired");
		expect((prior?.metadata as Record<string, unknown>)?.expiredReason).toBe(
			"superseded_by_newer_draft",
		);
		// Exactly one pending draft remains for the conversation (invariant holds).
		const pending = db.message_drafts.filter(
			(r) => r.conversation_id === "conversation-1" && r.status === "pending",
		);
		expect(pending).toHaveLength(1);
		expect(pending[0].id).toBe(result.draftId);
	});

	it("persists a non-sendable message_drafts row for human_review outcomes", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const response = {
			...validResponse,
			runId: "gb-run-2",
			status: "human_review",
			draft: undefined,
		} as const;

		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-2",
				response,
			},
		);

		expect(result.action).toBe("created_draft");
		expect(result.route).toBe("human_review");
		expect(result.draftId).toBeTruthy();
		expect(result.blockedBy).toEqual(["status_human_review"]);
		expect(db.message_drafts).toHaveLength(1);
		expect(db.message_drafts[0]).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			source: "ai_agent",
			content: "[gb-agent:human_review] non-sendable handoff packet",
			status: "pending",
			route: "human_review",
			intent: "connector.gb-customer-agent.human_review",
			inbound_message_id: "message-1",
		});
		expect(db.message_drafts[0].metadata).toMatchObject({
			finalizerVersion: "connector_draft_run_finalizer_v1",
			status: "human_review",
			connector: {
				id: "gb-customer-agent",
				runId: "gb-run-2",
			},
			policyDecisions: {
				draftOnly: true,
				externalSendQueued: false,
				requiresHumanApproval: true,
			},
		});
		expect(db.responder_runs).toHaveLength(1);
		expect(db.responder_runs[0]).toMatchObject({
			finalizer_action: "created_draft",
			route: "human_review",
			review_outcome: "pending",
			draft_id: result.draftId,
			blocked_reasons: ["status_human_review"],
			handoff_required: true,
			handoff_reason: "needs_human",
		});
	});

	it("records non-draft connector outcomes without inserting message_drafts", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const response = {
			...validResponse,
			runId: "gb-run-2b",
			status: "no_reply",
			draft: undefined,
		} as const;

		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-2b",
				response,
			},
		);

		expect(result.action).toBe("skipped_no_draft");
		expect(result.blockedBy).toContain("status_no_reply");
		expect(db.message_drafts).toEqual([]);
		expect(db.responder_runs).toHaveLength(1);
		expect(db.responder_runs[0]).toMatchObject({
			finalizer_action: "skipped_no_draft",
			review_outcome: "not_reviewable",
			route: "no_reply",
		});
	});

	// ── Soft-end (PR B) receiver: typed no_reply metadata passthrough ─────────

	it("surfaces typed noReply metadata and stop/suppress intent on a no_reply run", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const response = {
			...validResponse,
			runId: "gb-run-soft-end",
			status: "no_reply",
			draft: undefined,
			noReply: {
				reason: "soft_close",
				confidence: 0.92,
				source: "deterministic",
			},
			suppressFollowups: true,
			stopAutonomousContinuation: true,
		} as const;

		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-soft-end",
				response,
			},
		);

		// No customer-visible draft → cannot auto-send, by construction.
		expect(result.action).toBe("skipped_no_draft");
		expect(db.message_drafts).toEqual([]);
		// Typed summary reaches the caller (worker broadcast / continuation logic)
		// without anyone having to re-parse metadata.connectorResponse.
		expect(result.connectorStatus).toBe("no_reply");
		expect(result.noReplyReason).toBe("soft_close");
		expect(result.stopAutonomousContinuation).toBe(true);
		expect(result.suppressFollowups).toBe(true);

		const run = db.responder_runs[0] as Record<string, unknown>;
		const metadata = run.metadata as {
			softEnd: Record<string, unknown>;
			connectorResponse: { noReply?: unknown };
		};
		expect(metadata.softEnd).toEqual({
			connectorStatus: "no_reply",
			noReplyReason: "soft_close",
			stopAutonomousContinuation: true,
			suppressFollowups: true,
		});
		// The full connector envelope is still stored verbatim for audit.
		expect(metadata.connectorResponse.noReply).toEqual({
			reason: "soft_close",
			confidence: 0.92,
			source: "deterministic",
		});
	});

	it("defaults a bare no_reply (no typed metadata) to stop + suppress", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-bare-no-reply",
				response: {
					...validResponse,
					runId: "gb-run-bare-no-reply",
					status: "no_reply",
					draft: undefined,
				},
			},
		);

		expect(result.connectorStatus).toBe("no_reply");
		expect(result.noReplyReason).toBeUndefined();
		expect(result.stopAutonomousContinuation).toBe(true);
		expect(result.suppressFollowups).toBe(true);
	});

	it("leaves ordinary drafts free to continue the chain", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-1",
				response: validResponse,
			},
		);

		expect(result.action).toBe("created_draft");
		expect(result.connectorStatus).toBe("draft_created");
		expect(result.stopAutonomousContinuation).toBe(false);
		expect(result.suppressFollowups).toBe(false);
	});

	it("does not create a draft when a later replay changes a recorded no-draft run", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const admin = createFakeAdmin(db) as never;
		const noDraftResponse = {
			...validResponse,
			runId: "gb-run-3",
			status: "no_reply",
			draft: undefined,
		} as const;
		const input = {
			workspaceId: "ws-1",
			conversationId: "conversation-1",
			inboundMessageId: "message-1",
			connectorId: "gb-customer-agent",
			connectorRunId: "gb-run-3",
			response: noDraftResponse,
		};

		const first = await recordConnectorDraftRunInSupabase(admin, input);
		const second = await recordConnectorDraftRunInSupabase(admin, {
			...input,
			response: { ...validResponse, runId: "gb-run-3" },
		});

		expect(first.action).toBe("skipped_no_draft");
		expect(second.action).toBe("duplicate_skipped");
		expect(second.draftId).toBeNull();
		expect(second.blockedBy).toEqual(["status_no_reply", "missing_draft"]);
		expect(db.message_drafts).toEqual([]);
		expect(db.responder_runs).toHaveLength(1);
	});

	it("rejects response connector/run mismatches before writing", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		await expect(
			recordConnectorDraftRunInSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-expected",
				response: validResponse,
			}),
		).rejects.toThrow(/response runId gb-run-1 does not match input/);
		expect(db.message_drafts).toEqual([]);
		expect(db.responder_runs).toEqual([]);
	});

	it("supersedes prior pending drafts for the conversation before inserting the new one", async () => {
		const db: FakeDb = {
			message_drafts: [
				{
					id: "old-draft-1",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					status: "pending",
					route: "draft_reply",
					metadata: { escalation: "keep-me" },
				},
				{
					id: "old-draft-2",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					status: "pending",
					route: "human_review",
					metadata: {},
				},
				// A pending draft on a different conversation must be untouched.
				{
					id: "other-conv",
					workspace_id: "ws-1",
					conversation_id: "conversation-2",
					status: "pending",
					route: "draft_reply",
					metadata: {},
				},
			],
			responder_runs: [],
		};

		const result = await recordConnectorDraftRunInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-1",
				response: validResponse,
			},
		);

		expect(result.action).toBe("created_draft");
		// Prior pending drafts for this conversation are now expired with an
		// audit marker; existing metadata is merged (not clobbered).
		const old1 = db.message_drafts.find((d) => d.id === "old-draft-1");
		const old2 = db.message_drafts.find((d) => d.id === "old-draft-2");
		expect(old1?.status).toBe("expired");
		expect(old2?.status).toBe("expired");
		expect((old1?.metadata as Record<string, unknown>).expiredReason).toBe(
			"superseded_by_newer_draft",
		);
		expect((old1?.metadata as Record<string, unknown>).escalation).toBe(
			"keep-me",
		);
		// The other conversation's draft is left pending.
		expect(db.message_drafts.find((d) => d.id === "other-conv")?.status).toBe(
			"pending",
		);
		// The freshly-inserted draft stays pending (the one live draft).
		const inserted = db.message_drafts.find((d) => d.id === result.draftId);
		expect(inserted?.status).toBe("pending");
		expect(inserted?.conversation_id).toBe("conversation-1");
	});
});

describe("recordConnectorDraftRunFailureInSupabase", () => {
	it("records error_type and error_message on the failed responder run", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		const result = await recordConnectorDraftRunFailureInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-fail-1",
				outcome: "failed",
				reason: "connector returned unrecognized_keys: reviewRecommended",
				latencyMs: 900,
			},
		);

		expect(result.action).toBe("recorded");
		expect(db.responder_runs).toHaveLength(1);
		const run = db.responder_runs[0];
		expect(run?.run_status).toBe("failed");
		expect(run?.error_type).toBe("failed");
		expect(run?.error_message).toBe(
			"connector returned unrecognized_keys: reviewRecommended",
		);
		expect(run?.blocked_reasons).toEqual(["connector_run_failed"]);
	});

	it("defaults error_message to null when no reason is provided", async () => {
		const db: FakeDb = { message_drafts: [], responder_runs: [] };
		await recordConnectorDraftRunFailureInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-fail-2",
				outcome: "timeout",
			},
		);

		const run = db.responder_runs[0];
		expect(run?.error_type).toBe("timeout");
		expect(run?.error_message).toBeNull();
	});
});
