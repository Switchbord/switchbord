import { describe, expect, it } from "vitest";
import {
	claimNextOutboxJobLeaseFromSupabase,
	claimNextRealtimeOutboxJobLeaseFromSupabase,
	completeOutboxJobLeaseInSupabase,
	failOutboxJobLeaseInSupabase,
	heartbeatOutboxJobLeaseInSupabase,
	listDeadLetterOutboxJobsFromSupabase,
	releaseExpiredOutboxLeasesInSupabase,
} from "../outbox-lease";

type Row = Record<string, unknown>;
type RpcResponse = { data: unknown; error: { message: string } | null };

const leasedRow = (overrides: Row = {}): Row => ({
	attempt_count: 1,
	attempts: 2,
	channel_id: null,
	created_at: "2026-11-16T10:00:00.000Z",
	dedupe_key: null,
	finished_at: null,
	id: "job-1",
	job_type: "message.dispatch",
	last_error: null,
	lease_expires_at: "2026-11-16T10:02:01.000Z",
	lease_token: "token-1",
	max_attempts: 10,
	payload: { secret: "payload" },
	priority: 10,
	result: {},
	retry_after: null,
	retry_deadline_at: null,
	scheduled_at: "2026-11-16T10:00:00.000Z",
	started_at: "2026-11-16T10:00:01.000Z",
	status: "running",
	trace_id: null,
	updated_at: "2026-11-16T10:00:01.000Z",
	workspace_id: "workspace-1",
	...overrides,
});

const createFakeAdmin = (responses: Record<string, RpcResponse>) => {
	const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
	const selects: string[] = [];
	const filters: Array<[string, unknown]> = [];
	const admin = {
		rpc(fn: string, args: Record<string, unknown>) {
			rpcCalls.push({ fn, args });
			return Promise.resolve(responses[fn] ?? { data: [], error: null });
		},
		from(_table: string) {
			const query = {
				select(columns: string) {
					selects.push(columns);
					return query;
				},
				eq(column: string, value: unknown) {
					filters.push([column, value]);
					return query;
				},
				order() {
					return query;
				},
				limit() {
					return Promise.resolve(
						responses.__select ?? { data: [], error: null },
					);
				},
			};
			return query;
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: minimal fake of the admin client
	return { admin: admin as any, rpcCalls, selects, filters };
};

describe("fenced outbox lease adapter", () => {
	it("claims with a lease and maps the token, expiry and rate-limit counter", async () => {
		const { admin, rpcCalls } = createFakeAdmin({
			claim_next_outbox_job_leased: { data: [leasedRow()], error: null },
		});

		const lease = await claimNextOutboxJobLeaseFromSupabase(admin, {
			includeJobTypes: ["agent.run"],
			excludeJobTypes: [],
			leaseSeconds: 120,
		});

		expect(rpcCalls).toEqual([
			{
				fn: "claim_next_outbox_job_leased",
				args: { p_include_job_types: ["agent.run"], p_lease_seconds: 120 },
			},
		]);
		expect(lease).toMatchObject({
			leaseToken: "token-1",
			leaseExpiresAt: "2026-11-16T10:02:01.000Z",
			rateLimitCount: 2,
			job: { id: "job-1", jobType: "message.dispatch", attemptCount: 1 },
		});
		expect(lease?.retryDeadlineAt).toBeUndefined();
	});

	it("returns null when nothing is claimable and throws on RPC errors", async () => {
		const empty = createFakeAdmin({
			claim_next_realtime_outbox_job_leased: { data: [], error: null },
		});
		await expect(
			claimNextRealtimeOutboxJobLeaseFromSupabase(empty.admin, {
				leaseSeconds: 60,
			}),
		).resolves.toBeNull();
		expect(empty.rpcCalls[0]).toEqual({
			fn: "claim_next_realtime_outbox_job_leased",
			args: { p_lease_seconds: 60 },
		});

		const failing = createFakeAdmin({
			claim_next_outbox_job_leased: {
				data: null,
				error: { message: "function does not exist" },
			},
		});
		await expect(
			claimNextOutboxJobLeaseFromSupabase(failing.admin, { leaseSeconds: 60 }),
		).rejects.toThrow("claim next outbox job lease: function does not exist");
	});

	it("fails closed when a claimed row carries no lease token", async () => {
		const { admin } = createFakeAdmin({
			claim_next_outbox_job_leased: {
				data: [leasedRow({ lease_token: null })],
				error: null,
			},
		});
		await expect(
			claimNextOutboxJobLeaseFromSupabase(admin, { leaseSeconds: 60 }),
		).rejects.toThrow(/without a lease token/);
	});

	it("completes only with the lease token and reports a lost lease as null", async () => {
		const done = createFakeAdmin({
			complete_outbox_job_leased: {
				data: [leasedRow({ status: "completed", lease_token: null })],
				error: null,
			},
		});
		const completed = await completeOutboxJobLeaseInSupabase(done.admin, {
			jobId: "job-1",
			leaseToken: "token-1",
		});
		expect(done.rpcCalls[0]).toEqual({
			fn: "complete_outbox_job_leased",
			args: { p_job_id: "job-1", p_lease_token: "token-1" },
		});
		expect(completed?.status).toBe("completed");

		const fenced = createFakeAdmin({
			complete_outbox_job_leased: { data: [], error: null },
		});
		await expect(
			completeOutboxJobLeaseInSupabase(fenced.admin, {
				jobId: "job-1",
				leaseToken: "stale-token",
			}),
		).resolves.toBeNull();
	});

	it("passes the failure outcome, error and retry fields to the fenced fail RPC", async () => {
		const { admin, rpcCalls } = createFakeAdmin({
			fail_outbox_job_leased: {
				data: [leasedRow({ status: "rate_limited", attempt_count: 0 })],
				error: null,
			},
		});
		const failed = await failOutboxJobLeaseInSupabase(admin, {
			jobId: "job-1",
			leaseToken: "token-1",
			outcome: "rate_limited",
			errorMessage: "Meta rate limit (131056)",
			retryAt: "2026-11-16T10:01:00.000Z",
			retryDeadlineAt: "2026-11-17T10:00:00.000Z",
		});
		expect(rpcCalls[0]).toEqual({
			fn: "fail_outbox_job_leased",
			args: {
				p_job_id: "job-1",
				p_lease_token: "token-1",
				p_outcome: "rate_limited",
				p_error: "Meta rate limit (131056)",
				p_retry_at: "2026-11-16T10:01:00.000Z",
				p_retry_deadline_at: "2026-11-17T10:00:00.000Z",
			},
		});
		expect(failed?.status).toBe("rate_limited");

		const deadLetter = createFakeAdmin({
			fail_outbox_job_leased: { data: [], error: null },
		});
		await expect(
			failOutboxJobLeaseInSupabase(deadLetter.admin, {
				jobId: "job-1",
				leaseToken: "stale-token",
				outcome: "dead_letter",
				errorMessage: "boom",
			}),
		).resolves.toBeNull();
		expect(deadLetter.rpcCalls[0]?.args).toEqual({
			p_job_id: "job-1",
			p_lease_token: "stale-token",
			p_outcome: "dead_letter",
			p_error: "boom",
			p_retry_at: null,
			p_retry_deadline_at: null,
		});
	});

	it("returns the extended expiry from a heartbeat, or null once the lease is lost", async () => {
		const alive = createFakeAdmin({
			heartbeat_outbox_job_lease: {
				data: "2026-11-16T10:04:00.000Z",
				error: null,
			},
		});
		await expect(
			heartbeatOutboxJobLeaseInSupabase(alive.admin, {
				jobId: "job-1",
				leaseToken: "token-1",
				leaseSeconds: 120,
			}),
		).resolves.toBe("2026-11-16T10:04:00.000Z");
		expect(alive.rpcCalls[0]).toEqual({
			fn: "heartbeat_outbox_job_lease",
			args: {
				p_job_id: "job-1",
				p_lease_token: "token-1",
				p_lease_seconds: 120,
			},
		});

		const lost = createFakeAdmin({
			heartbeat_outbox_job_lease: { data: null, error: null },
		});
		await expect(
			heartbeatOutboxJobLeaseInSupabase(lost.admin, {
				jobId: "job-1",
				leaseToken: "token-1",
				leaseSeconds: 120,
			}),
		).resolves.toBeNull();
	});

	it("reports released and dead-lettered counts from the lease sweep", async () => {
		const { admin, rpcCalls } = createFakeAdmin({
			release_expired_outbox_leases: {
				data: [{ released_count: 3, dead_lettered_count: 1 }],
				error: null,
			},
		});
		await expect(
			releaseExpiredOutboxLeasesInSupabase(admin, { legacyMaxAgeMinutes: 10 }),
		).resolves.toEqual({ released: 3, deadLettered: 1 });
		expect(rpcCalls[0]).toEqual({
			fn: "release_expired_outbox_leases",
			args: { p_legacy_max_age: "10 minutes" },
		});
	});

	it("lists dead-lettered jobs without selecting payload contents", async () => {
		const { admin, selects, filters } = createFakeAdmin({
			__select: {
				data: [
					{
						id: "job-9",
						workspace_id: "workspace-1",
						job_type: "message.dispatch",
						attempt_count: 10,
						max_attempts: 10,
						attempts: 0,
						created_at: "2026-11-16T09:00:00.000Z",
						finished_at: "2026-11-16T10:00:00.000Z",
						retry_deadline_at: null,
						last_error: "provider unavailable",
					},
				],
				error: null,
			},
		});
		const rows = await listDeadLetterOutboxJobsFromSupabase(admin, {
			limit: 20,
			jobType: "message.dispatch",
		});
		expect(selects[0]).not.toContain("payload");
		expect(filters).toEqual([
			["status", "dead_letter"],
			["job_type", "message.dispatch"],
		]);
		expect(rows).toEqual([
			{
				jobId: "job-9",
				workspaceId: "workspace-1",
				jobType: "message.dispatch",
				attemptCount: 10,
				maxAttempts: 10,
				rateLimitCount: 0,
				createdAt: "2026-11-16T09:00:00.000Z",
				finishedAt: "2026-11-16T10:00:00.000Z",
				retryDeadlineAt: null,
				lastError: "provider unavailable",
			},
		]);
	});
});
