import { beforeEach, describe, expect, it, vi } from "vitest";

const executeAgentMock = vi.hoisted(() => vi.fn());
const recordLlmUsageMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const insertAuditLogMock = vi.hoisted(() => vi.fn());
const queueOutboxJobMock = vi.hoisted(() => vi.fn());
const persistResponseAiOptOutInSupabaseMock = vi.hoisted(() => vi.fn());
const runResponseAiDraftFinalizerInSupabaseMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/ai", () => ({
	executeAgent: executeAgentMock,
	recordLlmUsage: recordLlmUsageMock,
}));

vi.mock("@repo/database", () => ({
	OUTBOX_PRIORITY: {
		OPERATOR_DISPATCH: 10,
	},
	readWorkspaceSecret: readWorkspaceSecretMock,
	insertAuditLog: insertAuditLogMock,
	queueOutboxJob: queueOutboxJobMock,
	persistResponseAiOptOutInSupabase: persistResponseAiOptOutInSupabaseMock,
	runResponseAiDraftFinalizerInSupabase:
		runResponseAiDraftFinalizerInSupabaseMock,
}));

type Row = Record<string, unknown>;

class FakeQuery {
	private operation: "select" | "insert" | "update" | null = null;
	private filters = new Map<string, unknown>();
	private readonly insertRows: Row[] = [];
	private updateValues: Row = {};

	constructor(
		private readonly table: string,
		private readonly db: Record<string, Row[]>,
		private readonly reads: string[],
	) {}

	select(_columns?: string): this {
		this.operation ??= "select";
		return this;
	}

	eq(column: string, value: unknown): this {
		this.filters.set(column, value);
		return this;
	}

	order(_column: string, _options?: unknown): this {
		return this;
	}

	limit(_count: number): this {
		return this;
	}

	insert(values: Row | Row[]): this {
		this.operation = "insert";
		this.insertRows.push(...(Array.isArray(values) ? values : [values]));
		return this;
	}

	update(values: Row): this {
		this.operation = "update";
		this.updateValues = values;
		return this;
	}

	maybeSingle(): Promise<{ data: Row | null; error: null }> {
		this.reads.push(this.table);
		return Promise.resolve({
			data: this.matchingRows()[0] ?? null,
			error: null,
		});
	}

	single(): Promise<{ data: Row | null; error: null }> {
		if (this.operation === "insert") {
			const inserted = {
				id: `${this.table}-${this.db[this.table].length + 1}`,
				...this.insertRows[0],
			};
			this.db[this.table].push(inserted);
			return Promise.resolve({ data: inserted, error: null });
		}
		this.reads.push(this.table);
		return Promise.resolve({
			data: this.matchingRows()[0] ?? null,
			error: null,
		});
	}

	// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
	then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
		onfulfilled?:
			| ((value: {
					data: Row[];
					error: null;
			  }) => TResult1 | PromiseLike<TResult1>)
			| null,
		onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
	): Promise<TResult1 | TResult2> {
		if (this.operation === "update") {
			for (const row of this.matchingRows())
				Object.assign(row, this.updateValues);
		}
		if (this.operation === "insert") {
			this.db[this.table] ??= [];
			const inserted = this.insertRows.map((row, index) => ({
				id: row.id ?? `${this.table}-${this.db[this.table].length + index + 1}`,
				...row,
			}));
			this.db[this.table].push(...inserted);
			return Promise.resolve({ data: inserted, error: null }).then(
				onfulfilled,
				onrejected,
			);
		}
		return Promise.resolve({ data: this.matchingRows(), error: null }).then(
			onfulfilled,
			onrejected,
		);
	}

	private matchingRows(): Row[] {
		return (this.db[this.table] ?? []).filter((row) =>
			Array.from(this.filters.entries()).every(
				([column, value]) => row[column] === value,
			),
		);
	}
}

const createAgentRunDb = () => ({
	outbox_jobs: [
		{
			id: "job-1",
			workspace_id: "workspace-1",
			status: "running",
		},
	],
	conversations: [
		{
			id: "conversation-1",
			workspace_id: "workspace-1",
			channel_id: "channel-1",
			contact_id: "contact-1",
			service_window_state: "open",
			service_window_closes_at: null,
		},
	],
	messages: [
		{
			id: "message-1",
			workspace_id: "workspace-1",
			conversation_id: "conversation-1",
			direction: "inbound",
			body: "Hello",
			created_at: "2026-01-01T00:00:00.000Z",
		},
	],
	ai_agents: [
		{
			id: "agent-1",
			workspace_id: "workspace-1",
			name: "Responder",
			provider: "openrouter",
			model: "model-1",
			system_prompt: "Be helpful",
			temperature: 0,
			max_tokens: 256,
			tools: [],
			use_case: "customer_response",
			is_active: true,
		},
	],
	contacts: [
		{
			id: "contact-1",
			workspace_id: "workspace-1",
			subscriber_status: "subscribed",
			consent_state: "opted_in",
		},
	],
	message_drafts: [],
	ai_agent_executions: [],
	consent_events: [],
});

const createAdmin = (db: Record<string, Row[]>, reads: string[] = []) => ({
	from: (table: string) => new FakeQuery(table, db, reads),
});

describe("runResponseAiAgentJob", () => {
	beforeEach(() => {
		executeAgentMock.mockReset();
		executeAgentMock.mockResolvedValue({
			text: JSON.stringify({
				version: "responder_output_v1",
				route: "draft_reply",
				intent: "generic_reply",
				confidence: 0.7,
				replyDraft: "Draft response",
				qualification: {
					status: "unknown",
					interestLevel: "unknown",
					bookingStatus: "unknown",
					requestedFollowUp: false,
					reasons: ["generic response"],
				},
				handoff: { required: false, reason: "none" },
				evidenceRefs: [{ type: "message", id: "message-1" }],
			}),
			usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
			toolCalls: [],
			durationMs: 1,
		});
		recordLlmUsageMock.mockReset();
		readWorkspaceSecretMock.mockReset();
		readWorkspaceSecretMock.mockResolvedValue("test-api-key");
		insertAuditLogMock.mockReset();
		queueOutboxJobMock.mockReset();
		persistResponseAiOptOutInSupabaseMock.mockReset();
		persistResponseAiOptOutInSupabaseMock.mockResolvedValue({
			persisted: true,
			contactId: "contact-1",
		});
		runResponseAiDraftFinalizerInSupabaseMock.mockReset();
		runResponseAiDraftFinalizerInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-1",
			idempotencyKey: "key-1",
			route: "draft_reply",
		});
	});

	it("composes the generic agent.run AI path outside packages/database", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();

		const result = await runResponseAiAgentJob({
			admin: createAdmin(db) as never,
			job: {
				id: "job-1",
				workspaceId: "workspace-1",
				jobType: "agent.run",
				status: "running",
				priority: 60,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "agent.run",
			},
			payload: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				messageId: "message-1",
				mode: "auto_send",
				triggerSource: "webhook.inbound",
			},
		});

		expect(result.summary).toContain("proposed draft");
		expect(executeAgentMock).toHaveBeenCalledWith(
			expect.objectContaining({
				agent: expect.objectContaining({
					id: "agent-1",
					useCase: "customer_response",
					sendMode: "draft_only",
				}),
				workspaceId: "workspace-1",
				conversationId: "conversation-1",
			}),
		);
		expect(runResponseAiDraftFinalizerInSupabaseMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "workspace-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				agentId: "agent-1",
				executionId: null,
				provider: "openrouter",
				model: "openrouter/model-1",
				inputTokens: 1,
				outputTokens: 1,
				totalTokens: 2,
				responderOutput: expect.objectContaining({
					version: "responder_output_v1",
					route: "draft_reply",
					replyDraft: "Draft response",
				}),
			}),
		);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("does not finalize a draft when agent.run is cancelled after model execution", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		executeAgentMock.mockImplementationOnce(async () => {
			db.outbox_jobs[0].status = "cancelled";
			return {
				text: JSON.stringify({
					version: "responder_output_v1",
					route: "draft_reply",
					intent: "generic_reply",
					confidence: 0.7,
				}),
				toolCalls: [],
				usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
			};
		});

		const result = await runResponseAiAgentJob({
			admin: createAdmin(db) as never,
			job: {
				id: "job-1",
				workspaceId: "workspace-1",
				jobType: "agent.run",
				status: "running",
				priority: 60,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "agent.run",
			},
			payload: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				messageId: "message-1",
				mode: "draft",
				triggerSource: "webhook.inbound",
			},
		});

		expect(result.summary).toContain("cancelled after model execution");
		expect(executeAgentMock).toHaveBeenCalled();
		expect(runResponseAiDraftFinalizerInSupabaseMock).not.toHaveBeenCalled();
		expect(insertAuditLogMock).not.toHaveBeenCalled();
		expect(db.message_drafts).toHaveLength(0);
	});

	it("skips model execution when agent.run is cancelled before model call", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		db.outbox_jobs[0].status = "cancelled";

		const result = await runResponseAiAgentJob({
			admin: createAdmin(db) as never,
			job: {
				id: "job-1",
				workspaceId: "workspace-1",
				jobType: "agent.run",
				status: "running",
				priority: 60,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "agent.run",
			},
			payload: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				messageId: "message-1",
				mode: "draft",
				triggerSource: "webhook.inbound",
			},
		});

		expect(result.summary).toContain("cancelled before model call");
		expect(executeAgentMock).not.toHaveBeenCalled();
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runResponseAiDraftFinalizerInSupabaseMock).not.toHaveBeenCalled();
	});

	it("skips draft creation for structured no_reply output", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		executeAgentMock.mockResolvedValueOnce({
			text: JSON.stringify({
				version: "responder_output_v1",
				route: "no_reply",
				intent: "customer_acknowledged",
				confidence: 0.86,
				qualification: {
					status: "unknown",
					interestLevel: "none",
					bookingStatus: "unknown",
					requestedFollowUp: false,
					reasons: ["customer acknowledgement does not need a reply"],
				},
				handoff: { required: false, reason: "none" },
				evidenceRefs: [{ type: "message", id: "message-1" }],
			}),
			usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
			toolCalls: [],
			durationMs: 1,
		});

		runResponseAiDraftFinalizerInSupabaseMock.mockResolvedValueOnce({
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey: "key-no-reply",
			route: "no_reply",
			blockedBy: ["route_no_reply"],
		});

		const result = await runResponseAiAgentJob({
			admin: createAdmin(db) as never,
			job: {
				id: "job-no-reply",
				workspaceId: "workspace-1",
				jobType: "agent.run",
				status: "running",
				priority: 60,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "agent.run",
			},
			payload: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				messageId: "message-1",
				mode: "draft",
				triggerSource: "webhook.inbound",
			},
		});

		expect(result.summary).toContain("produced no draft");
		expect(db.message_drafts).toHaveLength(0);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("fails closed for malformed structured output instead of creating a draft", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		executeAgentMock.mockResolvedValueOnce({
			text: JSON.stringify({
				version: "responder_output_v1",
				route: "auto_send_whatsapp",
				intent: "send_now",
				confidence: 1,
				replyDraft: "Send this now",
				qualification: {
					status: "unknown",
					interestLevel: "unknown",
					bookingStatus: "unknown",
					requestedFollowUp: false,
					reasons: ["bad route"],
				},
				handoff: { required: false, reason: "none" },
				evidenceRefs: [{ type: "message", id: "message-1" }],
			}),
			usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
			toolCalls: [],
			durationMs: 1,
		});

		await expect(
			runResponseAiAgentJob({
				admin: createAdmin(db) as never,
				job: {
					id: "job-malformed",
					workspaceId: "workspace-1",
					jobType: "agent.run",
					status: "running",
					priority: 60,
					createdAt: "2026-01-01T00:00:00.000Z",
					scheduledAt: "2026-01-01T00:00:00.000Z",
					attemptCount: 1,
					maxAttempts: 5,
					payloadSummary: "agent.run",
				},
				payload: {
					agentId: "agent-1",
					conversationId: "conversation-1",
					messageId: "message-1",
					mode: "draft",
					triggerSource: "webhook.inbound",
				},
			}),
		).rejects.toThrow("invalid generic responder structured output");
		expect(db.message_drafts).toHaveLength(0);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("skips before secrets or AI when contact is already opted out", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		db.contacts[0].subscriber_status = "unsubscribed";
		db.contacts[0].consent_state = "opted_out";

		const result = await runResponseAiAgentJob({
			admin: createAdmin(db) as never,
			job: {
				id: "job-already-opted-out",
				workspaceId: "workspace-1",
				jobType: "agent.run",
				status: "running",
				priority: 60,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "agent.run",
			},
			payload: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				messageId: "message-1",
				mode: "auto_send",
				triggerSource: "webhook.inbound",
			},
		});

		expect(result.summary).toContain("opted out");
		expect(persistResponseAiOptOutInSupabaseMock).not.toHaveBeenCalled();
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(executeAgentMock).not.toHaveBeenCalled();
		expect(db.message_drafts).toHaveLength(0);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("fails closed before secrets or AI when payload messageId is not an inbound message in the scoped workspace", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		db.messages[0].direction = "outbound";

		await expect(
			runResponseAiAgentJob({
				admin: createAdmin(db) as never,
				job: {
					id: "job-bad-message",
					workspaceId: "workspace-1",
					jobType: "agent.run",
					status: "running",
					priority: 60,
					createdAt: "2026-01-01T00:00:00.000Z",
					scheduledAt: "2026-01-01T00:00:00.000Z",
					attemptCount: 1,
					maxAttempts: 5,
					payloadSummary: "agent.run",
				},
				payload: {
					agentId: "agent-1",
					conversationId: "conversation-1",
					messageId: "message-1",
					mode: "auto_send",
					triggerSource: "webhook.inbound",
				},
			}),
		).rejects.toThrow("inbound message message-1 not found");

		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(executeAgentMock).not.toHaveBeenCalled();
		expect(db.message_drafts).toHaveLength(0);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("persists STOP opt-outs before generic agent.run resolves secrets, calls AI, or drafts", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		db.messages[0].body = "STOP";

		const result = await runResponseAiAgentJob({
			admin: createAdmin(db) as never,
			job: {
				id: "job-optout",
				workspaceId: "workspace-1",
				jobType: "agent.run",
				status: "running",
				priority: 60,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "agent.run",
			},
			payload: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				messageId: "message-1",
				mode: "auto_send",
				triggerSource: "webhook.inbound",
			},
		});

		expect(result.summary).toContain("persisted opt-out");
		expect(persistResponseAiOptOutInSupabaseMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "workspace-1",
				contactId: "contact-1",
				channelId: "channel-1",
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
				reason: "agent_run_keyword_opt_out",
				rawText: "STOP",
			}),
		);
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(executeAgentMock).not.toHaveBeenCalled();
		expect(db.message_drafts).toHaveLength(0);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("skips claimed agent.run when the conversation robot is paused", async () => {
		const { runResponseAiAgentJob } = await import("./response-ai-runtime");
		const db = createAgentRunDb();
		(db.conversations[0] as Record<string, unknown>).robot_paused_until =
			"infinity";

		const result = await runResponseAiAgentJob({
			admin: createAdmin(db) as never,
			job: {
				id: "job-paused",
				workspaceId: "workspace-1",
				jobType: "agent.run",
				status: "running",
				priority: 60,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "agent.run",
			},
			payload: {
				agentId: "agent-1",
				conversationId: "conversation-1",
				messageId: "message-1",
				mode: "auto_send",
				triggerSource: "webhook.inbound",
			},
		});

		expect(result.summary).toContain("robot paused");
		expect(executeAgentMock).not.toHaveBeenCalled();
		expect(runResponseAiDraftFinalizerInSupabaseMock).not.toHaveBeenCalled();
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});
});
