import { describe, expect, it } from "vitest";
import { getOutboxBacklogSnapshotFromSupabase, mapOutboxRow } from "../outbox";
import { mapOutboxRow as mapSharedOutboxRow } from "../shared";

describe("outbox observability mapping", () => {
	it("maps created_at to createdAt for queue latency metrics", () => {
		const job = mapSharedOutboxRow({
			attempt_count: 2,
			attempts: 2,
			channel_id: null,
			created_at: "2026-04-30T10:00:00.000Z",
			dedupe_key: "dedupe-1",
			finished_at: null,
			id: "job-1",
			job_type: "process_webhook_event",
			last_error: null,
			max_attempts: 5,
			payload: {},
			priority: 25,
			result: {},
			retry_after: null,
			scheduled_at: "2026-04-30T10:00:03.000Z",
			started_at: "2026-04-30T10:00:05.000Z",
			status: "running",
			trace_id: null,
			updated_at: "2026-04-30T10:00:05.000Z",
			workspace_id: "workspace-1",
		});

		expect(job).toMatchObject({
			createdAt: "2026-04-30T10:00:00.000Z",
			id: "job-1",
			scheduledAt: "2026-04-30T10:00:03.000Z",
			startedAt: "2026-04-30T10:00:05.000Z",
			workspaceId: "workspace-1",
		});
	});

	it("counts due pending jobs and returns safe next-due-pending metadata", async () => {
		const calls: {
			select?: string;
			selectOptions?: unknown;
			filters: readonly unknown[];
			orders: readonly unknown[];
			limit?: number;
		} = {
			filters: [],
			orders: [],
		};
		const filters: unknown[] = [];
		const orders: unknown[] = [];
		const query = {
			select(columns: string, options: unknown) {
				calls.select = columns;
				calls.selectOptions = options;
				return this;
			},
			eq(column: string, value: unknown) {
				filters.push(["eq", column, value]);
				return this;
			},
			lte(column: string, value: unknown) {
				filters.push(["lte", column, value]);
				return this;
			},
			order(column: string, options: unknown) {
				orders.push([column, options]);
				return this;
			},
			limit(value: number) {
				calls.limit = value;
				calls.filters = filters;
				calls.orders = orders;
				return Promise.resolve({
					count: 42,
					data: [
						{
							attempt_count: 2,
							created_at: "2026-04-30T10:00:00.000Z",
							id: "job-oldest",
							job_type: "message.dispatch",
							max_attempts: 5,
							priority: 80,
							scheduled_at: "2026-04-30T10:00:03.000Z",
							status: "pending",
							workspace_id: "workspace-oldest",
						},
					],
					error: null,
				});
			},
		};
		const admin = {
			from(table: string) {
				expect(table).toBe("outbox_jobs");
				return query;
			},
		};

		const snapshot = await getOutboxBacklogSnapshotFromSupabase(
			admin as never,
			{
				nowIso: "2026-04-30T10:01:00.000Z",
			},
		);

		expect(snapshot).toEqual({
			nextDuePending: {
				attemptCount: 2,
				createdAt: "2026-04-30T10:00:00.000Z",
				jobId: "job-oldest",
				jobType: "message.dispatch",
				maxAttempts: 5,
				priority: 80,
				scheduledAt: "2026-04-30T10:00:03.000Z",
				status: "pending",
				workspaceId: "workspace-oldest",
			},
			observedAt: "2026-04-30T10:01:00.000Z",
			pendingCount: 42,
		});
		expect(calls.select).toContain("id");
		expect(calls.select).toContain("workspace_id");
		expect(calls.select).not.toContain("payload");
		expect(calls.select).not.toContain("result");
		expect(calls.select).not.toContain("last_error");
		expect(calls.selectOptions).toEqual({ count: "exact" });
		expect(calls.filters).toEqual(
			expect.arrayContaining([
				["eq", "status", "pending"],
				["lte", "scheduled_at", "2026-04-30T10:01:00.000Z"],
			]),
		);
		expect(calls.orders).toEqual([
			["priority", { ascending: true }],
			["scheduled_at", { ascending: true }],
		]);
		expect(calls.limit).toBe(1);
	});
});
