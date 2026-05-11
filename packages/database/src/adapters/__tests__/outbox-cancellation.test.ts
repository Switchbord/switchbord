import { describe, expect, it } from "vitest";
import {
	completeOutboxJobInSupabase,
	failOutboxJobInSupabase,
	rateLimitOutboxJobInSupabase,
} from "../outbox";

type Row = Record<string, unknown>;

type FakeDb = {
	outbox_jobs: Row[];
};

const createFakeAdmin = (db: FakeDb) => ({
	from(table: keyof FakeDb) {
		const filters: Array<{ column: string; value: unknown }> = [];
		let patch: Row | null = null;
		const matchingRows = () =>
			db[table].filter((row) =>
				filters.every((filter) => row[filter.column] === filter.value),
			);
		const query = {
			update(nextPatch: Row) {
				patch = nextPatch;
				return query;
			},
			select() {
				return query;
			},
			eq(column: string, value: unknown) {
				filters.push({ column, value });
				return query;
			},
			maybeSingle() {
				const rows = matchingRows();
				if (patch) {
					for (const row of rows) Object.assign(row, patch);
				}
				return Promise.resolve({ data: rows[0] ?? null, error: null });
			},
		};
		return query;
	},
});

const runningJob = (overrides: Row = {}): Row => ({
	attempt_count: 1,
	attempts: 1,
	channel_id: null,
	created_at: "2026-05-10T10:00:00.000Z",
	dedupe_key: null,
	finished_at: null,
	id: "job-1",
	job_type: "agent.run",
	last_error: null,
	max_attempts: 5,
	payload: {},
	priority: 50,
	result: {},
	retry_after: null,
	scheduled_at: "2026-05-10T10:00:00.000Z",
	started_at: "2026-05-10T10:00:01.000Z",
	status: "running",
	trace_id: null,
	updated_at: "2026-05-10T10:00:01.000Z",
	workspace_id: "workspace-1",
	...overrides,
});

describe("outbox cancellation race guards", () => {
	it("does not complete a job that has already been cancelled", async () => {
		const db: FakeDb = {
			outbox_jobs: [runningJob({ status: "cancelled" })],
		};

		const result = await completeOutboxJobInSupabase(
			createFakeAdmin(db) as never,
			"job-1",
		);

		expect(result).toBeNull();
		expect(db.outbox_jobs[0]).toMatchObject({ status: "cancelled" });
	});

	it("does not retry or fail a job that has already been cancelled", async () => {
		const db: FakeDb = {
			outbox_jobs: [runningJob({ status: "cancelled" })],
		};

		const result = await failOutboxJobInSupabase(
			createFakeAdmin(db) as never,
			"job-1",
			"provider failed",
			"2026-05-10T10:01:00.000Z",
		);

		expect(result).toBeNull();
		expect(db.outbox_jobs[0]).toMatchObject({
			finished_at: null,
			last_error: null,
			status: "cancelled",
		});
	});

	it("does not rate-limit a job that has already been cancelled", async () => {
		const db: FakeDb = {
			outbox_jobs: [runningJob({ status: "cancelled" })],
		};

		const result = await rateLimitOutboxJobInSupabase(
			createFakeAdmin(db) as never,
			"job-1",
			"2026-05-10T10:01:00.000Z",
		);

		expect(result).toBeNull();
		expect(db.outbox_jobs[0]).toMatchObject({
			retry_after: null,
			status: "cancelled",
		});
	});
});
