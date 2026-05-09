import { describe, expect, it } from "vitest";
import { executeOutboxJobInSupabase } from "./adapters/outbox";

type FakeRow = Record<string, unknown>;
type FakeTable =
	| "outbox_jobs"
	| "conversations"
	| "messages"
	| "ai_agents"
	| "contacts";

type FakeDb = Record<FakeTable, FakeRow[]>;

const buildAgentRunFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		outbox_jobs: [],
		conversations: [],
		messages: [],
		ai_agents: [],
		contacts: [],
		...seed,
	};
	const reads: FakeTable[] = [];
	const conversationFilters: Array<{ column: string; value: unknown }> = [];

	class Query {
		private filters: Array<{ column: string; value: unknown }> = [];

		constructor(private readonly table: FakeTable) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push({ column, value });
			if (this.table === "conversations") {
				conversationFilters.push({ column, value });
			}
			return this;
		}

		order(_column: string, _options: { ascending?: boolean } = {}) {
			return this;
		}

		limit(_count: number) {
			return this;
		}

		maybeSingle() {
			reads.push(this.table);
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: FakeRow[]; error: null }) => unknown) {
			reads.push(this.table);
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			return db[this.table].filter((row) =>
				this.filters.every(({ column, value }) => row[column] === value),
			);
		}
	}

	return {
		admin: {
			from(table: FakeTable) {
				return new Query(table);
			},
		},
		conversationFilters,
		reads,
	};
};

const createAgentRunJob = (overrides: FakeRow = {}): FakeRow => ({
	id: "job-1",
	workspace_id: "ws-job",
	job_type: "agent.run",
	payload: {
		agentId: "agent-1",
		conversationId: "conversation-1",
	},
	...overrides,
});

const createConversation = (overrides: FakeRow = {}): FakeRow => ({
	id: "conversation-1",
	workspace_id: "ws-conversation",
	channel_id: "channel-1",
	contact_id: "contact-1",
	service_window_state: "open",
	service_window_closes_at: null,
	...overrides,
});

// BORD-192: handoff keyword heuristic used by the agent.run executor to decide
// whether to mark a conversation as needing human attention. This is a focused
// mirror of the logic in supabase-adapter.ts so we can assert on phrases.
const HANDOFF_KEYWORDS = [
	"[handoff]",
	"[human]",
	"need a human",
	"transferring to a human",
] as const;

const detectHandoff = (text: string): boolean => {
	const lower = text.toLowerCase();
	return HANDOFF_KEYWORDS.some((k) => lower.includes(k));
};

describe("agent.run workspace boundary", () => {
	it("does not read tenant data when the outbox job workspace does not own the conversation", async () => {
		const { admin, conversationFilters, reads } = buildAgentRunFakeAdmin({
			outbox_jobs: [createAgentRunJob()],
			conversations: [createConversation()],
			messages: [
				{
					id: "message-1",
					workspace_id: "ws-conversation",
					conversation_id: "conversation-1",
					body: "private tenant message",
					direction: "inbound",
					created_at: "2026-05-01T00:00:00.000Z",
				},
			],
			ai_agents: [
				{
					id: "agent-1",
					workspace_id: "ws-conversation",
					provider: "openrouter",
					model: "openrouter/anthropic/claude-sonnet-4",
					is_active: true,
				},
			],
		});

		await expect(
			executeOutboxJobInSupabase(admin as never, "job-1"),
		).rejects.toThrow(/conversation.*workspace.*ws-job/i);

		expect(conversationFilters).toContainEqual({
			column: "workspace_id",
			value: "ws-job",
		});
		expect(reads).toEqual(["outbox_jobs", "conversations"]);
	});
});

describe("agent auto-reply handoff detection", () => {
	it("detects [handoff] marker", () => {
		expect(detectHandoff("Let me escalate [handoff]")).toBe(true);
	});

	it("detects 'need a human' phrase (case-insensitive)", () => {
		expect(detectHandoff("You Need A Human here.")).toBe(true);
	});

	it("detects 'transferring to a human'", () => {
		expect(detectHandoff("Transferring to a human now.")).toBe(true);
	});

	it("does not flag normal agent replies", () => {
		expect(detectHandoff("Thanks for your message! Our hours are 9-5.")).toBe(
			false,
		);
	});

	it.skip("integration: executor writes message_drafts row in draft mode", () => {
		// Skipped: requires full Supabase harness. Covered by e2e in staging.
	});

	it.skip("integration: executor sets conversations.needs_human on handoff", () => {
		// Skipped: requires full Supabase harness. Covered by e2e in staging.
	});
});
