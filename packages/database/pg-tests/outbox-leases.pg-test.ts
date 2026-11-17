// BORD-1087 (T1) / BORD-1089 (W1): the fenced-lease outbox RPCs against real
// Postgres, through the real PostgREST and the production adapters. Until now
// they were only covered by a fake client and a single-session SQL script.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	claimNextOutboxJobLeaseFromSupabase,
	completeOutboxJobLeaseInSupabase,
	failOutboxJobLeaseInSupabase,
	heartbeatOutboxJobLeaseInSupabase,
	releaseExpiredOutboxLeasesInSupabase,
} from "../src/adapters/outbox-lease";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

const pool = createPool(20);
const rest = createRestClient("service_role");
const seeded: SeededWorkspace[] = [];

const freshWorkspace = async () => {
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	return ws;
};

const seedJobs = async (workspaceId: string, count: number) => {
	const result = await pool.query<{ id: string }>(
		`insert into public.outbox_jobs (workspace_id, job_type)
		 select $1, 'template.sync' from generate_series(1, $2) returning id`,
		[workspaceId, count],
	);
	return result.rows.map((row) => row.id);
};

const jobRow = async (id: string) =>
	(
		await pool.query<{
			status: string;
			lease_token: string | null;
			lease_expires_at: Date | null;
			attempt_count: number;
			finished_at: Date | null;
			last_error: string | null;
		}>(
			"select status, lease_token, lease_expires_at, attempt_count, finished_at, last_error from public.outbox_jobs where id = $1",
			[id],
		)
	).rows[0];

beforeAll(async () => {
	const ready = await pool.query(
		"select to_regprocedure('public.claim_next_outbox_job_leased(uuid,text[],text[],integer)') as fn",
	);
	expect(ready.rows[0].fn, "lease migration replayed").not.toBeNull();
});

afterAll(async () => {
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
});

describe("outbox fenced leases (real Postgres + PostgREST)", () => {
	it("claim → heartbeat → fenced complete", async () => {
		const ws = await freshWorkspace();
		const [jobId] = await seedJobs(ws.workspaceId, 1);

		const lease = await claimNextOutboxJobLeaseFromSupabase(rest, {
			workspaceId: ws.workspaceId,
			leaseSeconds: 30,
		});
		expect(lease?.job.id).toBe(jobId);
		expect(lease?.leaseToken).toMatch(/^[0-9a-f-]{36}$/);
		expect((await jobRow(jobId)).status).toBe("running");

		const extended = await heartbeatOutboxJobLeaseInSupabase(rest, {
			jobId,
			leaseToken: lease?.leaseToken ?? "",
			leaseSeconds: 300,
		});
		expect(extended).not.toBeNull();
		expect(new Date(extended ?? 0).getTime()).toBeGreaterThan(
			new Date(lease?.leaseExpiresAt ?? 0).getTime(),
		);

		const done = await completeOutboxJobLeaseInSupabase(rest, {
			jobId,
			leaseToken: lease?.leaseToken ?? "",
		});
		expect(done?.status).toBe("completed");
		const row = await jobRow(jobId);
		expect(row.lease_token).toBeNull();
		expect(row.lease_expires_at).toBeNull();
		expect(row.finished_at).not.toBeNull();
	});

	it("expiry sweep + re-claim fences the stale holder out of complete / fail / heartbeat", async () => {
		const ws = await freshWorkspace();
		const [jobId] = await seedJobs(ws.workspaceId, 1);
		const stale = await claimNextOutboxJobLeaseFromSupabase(rest, {
			workspaceId: ws.workspaceId,
			leaseSeconds: 30,
		});
		expect(stale?.job.id).toBe(jobId);

		// Age the lease instead of sleeping.
		await pool.query(
			"update public.outbox_jobs set started_at = now() - interval '5 minutes', lease_expires_at = now() - interval '1 second' where id = $1",
			[jobId],
		);
		const swept = await releaseExpiredOutboxLeasesInSupabase(rest, {
			legacyMaxAgeMinutes: 60,
		});
		expect(swept.released).toBeGreaterThanOrEqual(1);
		expect((await jobRow(jobId)).status).toBe("pending");

		const fresh = await claimNextOutboxJobLeaseFromSupabase(rest, {
			workspaceId: ws.workspaceId,
			leaseSeconds: 30,
		});
		expect(fresh?.job.id).toBe(jobId);
		expect(fresh?.leaseToken).not.toBe(stale?.leaseToken);
		expect((await jobRow(jobId)).attempt_count).toBe(2);

		const staleRef = { jobId, leaseToken: stale?.leaseToken ?? "" };
		expect(await completeOutboxJobLeaseInSupabase(rest, staleRef)).toBeNull();
		expect(
			await failOutboxJobLeaseInSupabase(rest, {
				...staleRef,
				outcome: "dead_letter",
				errorMessage: "late failure from the stale holder",
			}),
		).toBeNull();
		expect(
			await heartbeatOutboxJobLeaseInSupabase(rest, {
				...staleRef,
				leaseSeconds: 60,
			}),
		).toBeNull();
		expect((await jobRow(jobId)).status).toBe("running");

		const failed = await failOutboxJobLeaseInSupabase(rest, {
			jobId,
			leaseToken: fresh?.leaseToken ?? "",
			outcome: "retry",
			errorMessage: "synthetic retryable error",
			retryAt: new Date(Date.now() + 60_000).toISOString(),
		});
		expect(failed?.status).toBe("pending");
		const row = await jobRow(jobId);
		expect(row.lease_token).toBeNull();
		expect(row.last_error).toBe("synthetic retryable error");
	});

	it("a claimer that holds an uncommitted claim never shares its job (SKIP LOCKED)", async () => {
		const ws = await freshWorkspace();
		const jobIds = await seedJobs(ws.workspaceId, 2);
		const holder = await pool.connect();
		try {
			await holder.query("begin");
			const first = await holder.query<{ id: string }>(
				"select id from public.claim_next_outbox_job_leased($1, null, null, 60)",
				[ws.workspaceId],
			);
			expect(jobIds).toContain(first.rows[0].id);

			// While the first claim is still uncommitted, a second claimer gets
			// the other job immediately instead of the same one (or blocking).
			const started = Date.now();
			const second = await claimNextOutboxJobLeaseFromSupabase(rest, {
				workspaceId: ws.workspaceId,
				leaseSeconds: 60,
			});
			expect(Date.now() - started).toBeLessThan(5000);
			expect(second?.job.id).toBeDefined();
			expect(second?.job.id).not.toBe(first.rows[0].id);

			const third = await claimNextOutboxJobLeaseFromSupabase(rest, {
				workspaceId: ws.workspaceId,
				leaseSeconds: 60,
			});
			expect(third).toBeNull();
			await holder.query("commit");
			holder.release();
		} catch (error) {
			holder.release(true);
			throw error;
		}
	});

	it("40 concurrent claimers on 30 jobs: 30 distinct claims, 10 empty", async () => {
		const ws = await freshWorkspace();
		const jobIds = await seedJobs(ws.workspaceId, 30);
		const claims = await Promise.all(
			Array.from({ length: 40 }, () =>
				claimNextOutboxJobLeaseFromSupabase(rest, {
					workspaceId: ws.workspaceId,
					leaseSeconds: 60,
				}),
			),
		);
		const claimed = claims.flatMap((lease) => (lease ? [lease.job.id] : []));
		expect(claimed).toHaveLength(30);
		expect(new Set(claimed).size).toBe(30);
		expect(new Set(claimed)).toEqual(new Set(jobIds));
		const tokens = claims.flatMap((lease) => (lease ? [lease.leaseToken] : []));
		expect(new Set(tokens).size).toBe(30);
	});

	it("anon and authenticated cannot call the lease RPCs (BORD-1085 grants)", async () => {
		const ws = await freshWorkspace();
		await seedJobs(ws.workspaceId, 1);
		for (const role of ["anon", "authenticated"] as const) {
			const client = createRestClient(role, { sub: ws.workspaceId });
			await expect(
				claimNextOutboxJobLeaseFromSupabase(client, {
					workspaceId: ws.workspaceId,
					leaseSeconds: 60,
				}),
			).rejects.toThrow(/permission denied/i);
		}
		expect(
			(
				await pool.query(
					"select count(*)::int as n from public.outbox_jobs where workspace_id = $1 and status = 'pending'",
					[ws.workspaceId],
				)
			).rows[0].n,
		).toBe(1);
	});
});
