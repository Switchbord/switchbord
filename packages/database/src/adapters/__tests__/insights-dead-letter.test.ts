import { describe, expect, it } from "vitest";
import {
	getUsageStatsFromSupabase,
	listAccountAlertsFromSupabase,
	mapOutboxRowToAccountAlert,
} from "../insights";

/**
 * BORD-1089: the worker now ends exhausted jobs in the terminal 'dead_letter'
 * status instead of 'failed'. The operator failure views (account alerts,
 * usage "failed" counter) must keep showing them.
 */

type Call = { table: string; method: string; args: unknown[] };

const outboxRow = (overrides: Record<string, unknown> = {}) => ({
	attempt_count: 10,
	attempts: 0,
	channel_id: null,
	created_at: "2026-11-16T10:00:00.000Z",
	dedupe_key: null,
	finished_at: "2026-11-16T12:00:00.000Z",
	id: "job-dead-1",
	job_type: "message.dispatch",
	last_error: null,
	max_attempts: 10,
	payload: {},
	priority: 10,
	result: {},
	retry_after: null,
	scheduled_at: "2026-11-16T10:00:00.000Z",
	started_at: "2026-11-16T11:59:00.000Z",
	status: "dead_letter",
	trace_id: null,
	updated_at: "2026-11-16T12:00:00.000Z",
	workspace_id: "workspace-1",
	...overrides,
});

const createFakeAdmin = (tables: Record<string, unknown[]>) => {
	const calls: Call[] = [];
	const admin = {
		from(table: string) {
			const response = () =>
				table === "workspaces"
					? {
							data: {
								id: "workspace-1",
								slug: "ws",
								name: "Workspace",
								locale: "en",
								timezone: "UTC",
								metadata: {},
							},
							error: null,
						}
					: {
							data: tables[table] ?? [],
							error: null,
							count: (tables[table] ?? []).length,
						};
			const query: Record<string, unknown> = {};
			for (const method of [
				"select",
				"eq",
				"in",
				"gte",
				"lte",
				"order",
				"limit",
			]) {
				query[method] = (...args: unknown[]) => {
					calls.push({ table, method, args });
					return query;
				};
			}
			query.single = () => Promise.resolve(response());
			query.maybeSingle = () => Promise.resolve(response());
			// biome-ignore lint/suspicious/noThenProperty: awaitable fake query builder
			query.then = (
				resolve: (value: unknown) => unknown,
				reject: (reason: unknown) => unknown,
			) => Promise.resolve(response()).then(resolve, reject);
			return query;
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: minimal fake of the admin client
	return { admin: admin as any, calls };
};

describe("dead_letter in operator failure views", () => {
	it("maps a dead-lettered job to a high-severity open alert", () => {
		expect(mapOutboxRowToAccountAlert(outboxRow() as never)).toMatchObject({
			id: "outbox-job-dead-1",
			severity: "high",
			status: "open",
		});
		expect(
			mapOutboxRowToAccountAlert(
				outboxRow({ last_error: "provider unavailable" }) as never,
			),
		).toMatchObject({ severity: "critical", status: "open" });
	});

	it("account alerts query dead-lettered outbox jobs", async () => {
		const { admin, calls } = createFakeAdmin({ outbox_jobs: [outboxRow()] });

		const alerts = await listAccountAlertsFromSupabase(admin, "workspace-1");

		const statusFilter = calls.find(
			(call) =>
				call.table === "outbox_jobs" &&
				call.method === "in" &&
				call.args[0] === "status",
		);
		expect(statusFilter?.args[1]).toEqual(
			expect.arrayContaining(["failed", "dead_letter"]),
		);
		expect(alerts.map((alert) => alert.id)).toContain("outbox-job-dead-1");
	});

	it("usage stats count dead-lettered jobs as failed", async () => {
		const { admin } = createFakeAdmin({
			outbox_jobs: [
				{ status: "completed" },
				{ status: "failed" },
				{ status: "dead_letter" },
				{ status: "pending" },
			],
		});

		const stats = await getUsageStatsFromSupabase(admin, "workspace-1");

		expect(stats).toMatchObject({
			outboxJobsSuccess: 1,
			outboxJobsFailed: 2,
			outboxJobsPending: 1,
		});
	});
});
