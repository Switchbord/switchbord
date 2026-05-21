import { describe, expect, it } from "vitest";
import { getOutboxDoctorSnapshotInSupabase } from "./outbox-doctor";

type Row = Record<string, unknown>;
type Table = "outbox_jobs" | "messages" | "message_events" | "message_drafts";
type FakeDb = Record<Table, Row[]>;

const now = "2026-05-20T12:00:00.000Z";

const hoursAgo = (hours: number) =>
	new Date(Date.parse(now) - hours * 60 * 60 * 1000).toISOString();

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderColumn: string | null = null;
		private orderAscending = false;
		private rowLimit: number | null = null;

		constructor(private readonly table: Table) {}

		select(_columns = "*", _options?: { count?: "exact" }) {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		gte(column: string, value: string) {
			this.filters.push((row) => String(row[column] ?? "") >= value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			this.filters.push((row) => values.includes(row[column]));
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.orderColumn = column;
			this.orderAscending = options?.ascending === true;
			return this;
		}

		limit(value: number) {
			this.rowLimit = value;
			return this;
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query must be thenable because production code awaits the query builder.
		then<
			TResult1 = { data: Row[]; error: null; count: number },
			TResult2 = never,
		>(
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
		) {
			return Promise.resolve(this.result()).then(onfulfilled, onrejected);
		}

		private result() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderColumn) {
				const column = this.orderColumn;
				const direction = this.orderAscending ? 1 : -1;
				rows = [...rows].sort(
					(a, b) =>
						String(a[column] ?? "").localeCompare(String(b[column] ?? "")) *
						direction,
				);
			}
			const count = rows.length;
			if (this.rowLimit !== null) rows = rows.slice(0, this.rowLimit);
			return { data: rows.map((row) => ({ ...row })), error: null, count };
		}
	}

	return {
		from(table: Table) {
			if (!(table in db)) throw new Error(`missing fake table ${table}`);
			return new Query(table);
		},
	};
};

const baseDb = (): FakeDb => ({
	outbox_jobs: [],
	messages: [],
	message_events: [],
	message_drafts: [],
});

describe("getOutboxDoctorSnapshotInSupabase", () => {
	it("returns workspace-scoped aggregate health without raw customer content", async () => {
		const db = baseDb();
		db.outbox_jobs.push(
			{
				id: "job-pending-message-dispatch",
				workspace_id: "ws-1",
				job_type: "message.dispatch",
				status: "pending",
				created_at: hoursAgo(2),
				scheduled_at: hoursAgo(2),
				attempt_count: 0,
				max_attempts: 10,
				last_error: null,
				payload: {
					body: "raw customer body must not leak",
					to: "+39000111222",
				},
			},
			{
				id: "job-failed-message-dispatch",
				workspace_id: "ws-1",
				job_type: "message.dispatch",
				status: "failed",
				created_at: hoursAgo(1),
				scheduled_at: hoursAgo(1),
				attempt_count: 2,
				max_attempts: 10,
				last_error: "Meta dispatch failed for +39000111222: bearer SECRET",
				payload: { body: "do not expose" },
			},
			{
				id: "job-connector",
				workspace_id: "ws-1",
				job_type: "connector.draft_run",
				status: "completed",
				created_at: hoursAgo(3),
				scheduled_at: hoursAgo(3),
				attempt_count: 1,
				max_attempts: 3,
				last_error: null,
			},
			{
				id: "other-workspace",
				workspace_id: "ws-2",
				job_type: "message.dispatch",
				status: "failed",
				created_at: hoursAgo(1),
				scheduled_at: hoursAgo(1),
				attempt_count: 9,
				max_attempts: 10,
				last_error: "must not count",
			},
		);
		db.messages.push(
			{
				id: "message-queued",
				workspace_id: "ws-1",
				direction: "outbound",
				status: "queued",
				send_mode: "freeform",
				error_code: null,
				body: "Ciao Maria raw body",
				created_at: hoursAgo(1),
			},
			{
				id: "message-failed",
				workspace_id: "ws-1",
				direction: "outbound",
				status: "failed",
				send_mode: "freeform",
				error_code: "service_window_closed: +39000111222",
				body: "raw failed body",
				created_at: hoursAgo(1),
			},
			{
				id: "message-inbound",
				workspace_id: "ws-1",
				direction: "inbound",
				status: "delivered",
				send_mode: "freeform",
				created_at: hoursAgo(1),
			},
		);
		db.message_events.push(
			{
				id: "event-1",
				workspace_id: "ws-1",
				message_id: "message-queued",
				event_type: "provider.dispatch_requested",
				created_at: hoursAgo(1),
				payload: { request: "raw provider payload" },
			},
			{
				id: "event-2",
				workspace_id: "ws-1",
				message_id: "message-failed",
				event_type: "provider.dispatch_failed",
				created_at: hoursAgo(1),
				payload: { error: "raw provider error" },
			},
		);
		db.message_drafts.push(
			{
				id: "draft-pending",
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				status: "pending",
				source: "ai_agent",
				content: "raw draft content",
				proposed_at: hoursAgo(2),
				metadata: { connector: { id: "gb-customer-agent" } },
			},
			{
				id: "draft-accepted",
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				status: "accepted",
				source: "ai_agent",
				content: "raw accepted content",
				proposed_at: hoursAgo(1),
				metadata: { connector: { id: "gb-customer-agent" } },
			},
		);

		const snapshot = await getOutboxDoctorSnapshotInSupabase(
			createFakeAdmin(db) as never,
			"ws-1",
			{
				nowIso: now,
				sinceHours: 24,
			},
		);

		expect(snapshot.window).toMatchObject({ sinceHours: 24, to: now });
		expect(snapshot.outbox.byTypeStatus).toContainEqual({
			jobType: "message.dispatch",
			status: "pending",
			count: 1,
		});
		expect(snapshot.outbox.byTypeStatus).toContainEqual({
			jobType: "connector.draft_run",
			status: "completed",
			count: 1,
		});
		expect(snapshot.outbox.recentProblemJobs).toEqual([
			expect.objectContaining({
				jobId: "job-failed-message-dispatch",
				jobType: "message.dispatch",
				status: "failed",
				lastError: "Meta dispatch failed for [PHONE]: bearer [REDACTED]",
			}),
			expect.objectContaining({
				jobId: "job-pending-message-dispatch",
				status: "pending",
			}),
		]);
		expect(snapshot.messages.byStatus).toContainEqual({
			status: "queued",
			count: 1,
		});
		expect(snapshot.messages.byStatus).toContainEqual({
			status: "failed",
			count: 1,
		});
		expect(snapshot.messages.errorCodes).toEqual([
			{ errorCode: "service_window_closed: [PHONE]", count: 1 },
		]);
		expect(snapshot.providerEvents.byType).toContainEqual({
			eventType: "provider.dispatch_failed",
			count: 1,
		});
		expect(snapshot.drafts.gbAgentByStatus).toContainEqual({
			status: "pending",
			count: 1,
		});
		expect(snapshot.drafts.gbAgentByStatus).toContainEqual({
			status: "accepted",
			count: 1,
		});
		expect(snapshot.diagnosis).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: "message_dispatch_failed" }),
				expect.objectContaining({ code: "message_dispatch_backlog" }),
				expect.objectContaining({ code: "gb_agent_drafts_pending" }),
			]),
		);

		const serialized = JSON.stringify(snapshot);
		expect(serialized).not.toContain("raw customer body");
		expect(serialized).not.toContain("raw draft content");
		expect(serialized).not.toContain("+39000111222");
		expect(serialized).not.toContain("SECRET");
	});
});
