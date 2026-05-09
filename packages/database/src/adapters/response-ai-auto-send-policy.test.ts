import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const executeAgentMock = vi.hoisted(() => vi.fn());
const insertAuditLogMock = vi.hoisted(() => vi.fn());
const queueOutboxJobMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/ai", () => ({
	executeAgent: executeAgentMock,
	recordLlmUsage: vi.fn(),
}));

vi.mock("../vault-store", () => ({
	readWorkspaceSecret: vi.fn().mockResolvedValue("test-api-key"),
}));

vi.mock("./messages", () => ({
	dispatchMessageViaMetaInSupabase: vi.fn(),
	insertAuditLog: insertAuditLogMock,
	queueOutboxJobInSupabase: queueOutboxJobMock,
}));

import {
	executeOutboxJobInSupabase,
	isResponseAiAutoSendExperimentEnabled,
	resolveResponseAiSendMode,
} from "./outbox";

const ENV_KEY = "RESPONSE_AI_AUTO_SEND_EXPERIMENT_ENABLED";

type Row = Record<string, unknown>;

class FakeQuery {
	private operation: "select" | "insert" | "update" | null = null;
	private filters = new Map<string, unknown>();
	private readonly insertRows: Row[] = [];
	private updateValues: Row = {};

	constructor(
		private readonly table: string,
		private readonly db: Record<string, Row[]>,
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

		return Promise.resolve({
			data: this.matchingRows()[0] ?? null,
			error: null,
		});
	}

	// biome-ignore lint/suspicious/noThenProperty: the fake Supabase query builder intentionally supports awaitable query chains.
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
			for (const row of this.matchingRows()) {
				Object.assign(row, this.updateValues);
			}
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
			job_type: "agent.run",
			workspace_id: "workspace-1",
			payload: {
				conversationId: "conversation-1",
				mode: "auto_send",
				agentConfig: {
					id: "agent-1",
					name: "Margaret",
					provider: "openrouter",
					model: "model-1",
					systemPrompt: "",
					sendMode: "auto_send",
				},
			},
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
			id: "inbound-1",
			conversation_id: "conversation-1",
			direction: "inbound",
			body: "Hello",
			created_at: "2026-01-01T00:00:00.000Z",
		},
	],
	contacts: [{ id: "contact-1", subscriber_status: "subscribed" }],
	message_drafts: [],
	ai_agent_executions: [],
	audit_logs: [],
});

const createAdmin = (db: Record<string, Row[]>) => ({
	from: (table: string) => new FakeQuery(table, db),
});

describe("BORD-635 generic Response AI auto-send policy", () => {
	beforeEach(() => {
		executeAgentMock.mockReset();
		executeAgentMock.mockResolvedValue({
			text: "Draft response",
			usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
			toolCalls: [],
			durationMs: 1,
		});
		insertAuditLogMock.mockReset();
		insertAuditLogMock.mockResolvedValue({ error: null });
		queueOutboxJobMock.mockReset();
	});

	afterEach(() => {
		delete process.env[ENV_KEY];
	});

	it("downgrades payload auto_send to draft_only unless the experiment is explicitly enabled", () => {
		delete process.env[ENV_KEY];

		expect(resolveResponseAiSendMode("auto_send", "draft_only")).toBe(
			"draft_only",
		);
	});

	it("downgrades persisted agent auto_send to draft_only unless the experiment is explicitly enabled", () => {
		delete process.env[ENV_KEY];

		expect(resolveResponseAiSendMode(null, "auto_send")).toBe("draft_only");
	});

	it("allows auto_send only when RESPONSE_AI_AUTO_SEND_EXPERIMENT_ENABLED=true", () => {
		process.env[ENV_KEY] = "true";

		expect(isResponseAiAutoSendExperimentEnabled()).toBe(true);
		expect(resolveResponseAiSendMode("auto_send", "draft_only")).toBe(
			"auto_send",
		);
		expect(resolveResponseAiSendMode(null, "auto_send")).toBe("auto_send");
	});

	it("keeps draft payloads on the campaign-safe draft-only path", () => {
		process.env[ENV_KEY] = "true";

		expect(resolveResponseAiSendMode("draft", "auto_send")).toBe("draft_only");
	});

	it("runtime downgrades a generic auto_send agent.run job to a draft without queueing dispatch by default", async () => {
		delete process.env[ENV_KEY];
		const db = createAgentRunDb();

		const result = await executeOutboxJobInSupabase(
			createAdmin(db) as never,
			"job-1",
		);

		expect(result.summary).toContain("proposed draft");
		expect(executeAgentMock).toHaveBeenCalledWith(
			expect.objectContaining({
				agent: expect.objectContaining({ sendMode: "draft_only" }),
			}),
		);
		expect(db.message_drafts).toHaveLength(1);
		expect(db.messages).toHaveLength(1);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("runtime can still auto-send when the explicit experiment flag is enabled", async () => {
		process.env[ENV_KEY] = "true";
		const db = createAgentRunDb();

		const result = await executeOutboxJobInSupabase(
			createAdmin(db) as never,
			"job-1",
		);

		expect(result.summary).toContain("auto-sent reply");
		expect(executeAgentMock).toHaveBeenCalledWith(
			expect.objectContaining({
				agent: expect.objectContaining({ sendMode: "auto_send" }),
			}),
		);
		expect(db.message_drafts).toHaveLength(0);
		expect(db.messages).toHaveLength(2);
		expect(queueOutboxJobMock).toHaveBeenCalledOnce();
	});
});
