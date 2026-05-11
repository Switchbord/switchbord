import { beforeEach, describe, expect, it, vi } from "vitest";

const requireOperationsAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireOperationsAccess: requireOperationsAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
}));

type Row = Record<string, unknown>;
type TableName =
	| "audit_logs"
	| "campaigns"
	| "channels"
	| "conversations"
	| "message_drafts"
	| "outbox_jobs";

type FakeDb = Record<TableName, Row[]>;

const createQueryBuilder = (db: FakeDb, table: TableName) => {
	const state: {
		updatePatch?: Row;
		insertRows?: Row[];
		filters: Array<{ column: string; value: unknown }>;
		inFilters: Array<{ column: string; values: readonly unknown[] }>;
		selectColumns?: string;
	} = { filters: [], inFilters: [] };

	const applyFilters = (rows: Row[]) =>
		rows.filter((row) => {
			for (const filter of state.filters) {
				if (row[filter.column] !== filter.value) return false;
			}
			for (const filter of state.inFilters) {
				if (!filter.values.includes(row[filter.column])) return false;
			}
			return true;
		});

	const builder = {
		update(patch: Row) {
			state.updatePatch = patch;
			return builder;
		},
		insert(rowOrRows: Row | Row[]) {
			state.insertRows = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
			return builder;
		},
		select(columns = "*") {
			state.selectColumns = columns;
			return builder;
		},
		eq(column: string, value: unknown) {
			state.filters.push({ column, value });
			return builder;
		},
		in(column: string, values: readonly unknown[]) {
			state.inFilters.push({ column, values });
			return builder;
		},
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in route tests.
		then(resolve: (value: { data: Row[] | null; error: null }) => unknown) {
			if (state.insertRows) {
				db[table].push(...state.insertRows);
				return Promise.resolve({ data: state.insertRows, error: null }).then(
					resolve,
				);
			}
			const rows = applyFilters(db[table]);
			if (state.updatePatch) {
				for (const row of rows) {
					Object.assign(row, state.updatePatch);
				}
			}
			return Promise.resolve({ data: rows, error: null }).then(resolve);
		},
	};
	return builder;
};

const createFakeDb = (): FakeDb => ({
	audit_logs: [],
	campaigns: [
		{
			id: "campaign-1",
			workspace_id: "workspace-1",
			metadata: {
				flowAutomation: { enabled: true },
				responderAutomation: { enabled: true },
			},
		},
		{
			id: "campaign-other",
			workspace_id: "workspace-other",
			metadata: {
				flowAutomation: { enabled: true },
				responderAutomation: { enabled: true },
			},
		},
	],
	channels: [
		{
			id: "channel-1",
			workspace_id: "workspace-1",
			auto_reply_mode: "draft",
			auto_reply_agent_id: "agent-1",
		},
		{
			id: "channel-other",
			workspace_id: "workspace-other",
			auto_reply_mode: "draft",
			auto_reply_agent_id: "agent-other",
		},
	],
	conversations: [
		{
			id: "conversation-1",
			workspace_id: "workspace-1",
			needs_human: false,
		},
		{
			id: "conversation-other",
			workspace_id: "workspace-other",
			needs_human: false,
		},
	],
	message_drafts: [
		{
			id: "draft-1",
			workspace_id: "workspace-1",
			status: "pending",
		},
		{
			id: "draft-other",
			workspace_id: "workspace-other",
			status: "pending",
		},
	],
	outbox_jobs: [
		{
			id: "job-agent",
			workspace_id: "workspace-1",
			job_type: "agent.run",
			status: "pending",
		},
		{
			id: "job-journey",
			workspace_id: "workspace-1",
			job_type: "journey_trigger",
			status: "running",
		},
		{
			id: "job-legacy-journey",
			workspace_id: "workspace-1",
			job_type: "journey.trigger.legacy",
			status: "pending",
		},
		{
			id: "job-dispatch",
			workspace_id: "workspace-1",
			job_type: "message.dispatch",
			status: "pending",
		},
		{
			id: "job-other",
			workspace_id: "workspace-other",
			job_type: "agent.run",
			status: "pending",
		},
	],
});

describe("POST /api/ai/stop", () => {
	beforeEach(() => {
		requireOperationsAccessMock.mockReset();
		createAdminClientMock.mockReset();
	});

	it("stops workspace-scoped AI automation without cancelling normal dispatch jobs", async () => {
		const db = createFakeDb();
		createAdminClientMock.mockReturnValue({
			from: (table: TableName) => createQueryBuilder(db, table),
		});
		requireOperationsAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
			userId: "user-1",
		});
		const { POST } = await import("./route");

		const response = await POST();

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			ok: true,
			channelsUpdated: 1,
			activeJobsCancelled: 3,
			conversationsMarkedNeedsHuman: 1,
			pendingDraftsRejected: 1,
			campaignsUpdated: 1,
		});
		expect(db.channels[0]).toMatchObject({
			auto_reply_mode: "off",
			auto_reply_agent_id: null,
		});
		expect(db.channels[1]).toMatchObject({ auto_reply_mode: "draft" });
		expect(db.outbox_jobs.find((job) => job.id === "job-agent")).toMatchObject({
			status: "cancelled",
		});
		expect(
			db.outbox_jobs.find((job) => job.id === "job-journey"),
		).toMatchObject({
			status: "cancelled",
		});
		expect(
			db.outbox_jobs.find((job) => job.id === "job-legacy-journey"),
		).toMatchObject({
			status: "cancelled",
		});
		expect(
			db.outbox_jobs.find((job) => job.id === "job-dispatch"),
		).toMatchObject({
			status: "pending",
		});
		expect(db.outbox_jobs.find((job) => job.id === "job-other")).toMatchObject({
			status: "pending",
		});
		expect(db.message_drafts[0]).toMatchObject({ status: "rejected" });
		expect(db.message_drafts[1]).toMatchObject({ status: "pending" });
		expect(db.conversations[0]).toMatchObject({ needs_human: true });
		expect(db.conversations[1]).toMatchObject({ needs_human: false });
		expect(JSON.stringify(db.campaigns[0].metadata)).toContain(
			"operator_stop_ai_kill_switch",
		);
		expect(JSON.stringify(db.campaigns[0].metadata)).toContain(
			'"enabled":false',
		);
		expect(JSON.stringify(db.campaigns[1].metadata)).toContain(
			'"enabled":true',
		);
		expect(db.audit_logs).toHaveLength(1);
		expect(db.audit_logs[0]).toMatchObject({
			workspace_id: "workspace-1",
			actor_user_id: "user-1",
			action: "ai.stop_all",
		});
	});

	it("requires operations access", async () => {
		requireOperationsAccessMock.mockRejectedValue(new Error("forbidden"));
		const { POST } = await import("./route");

		const response = await POST();

		expect(response.status).toBe(403);
	});
});
