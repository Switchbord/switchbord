// BORD-1091 (ADR Q §3.3): the WORKER_DISPATCH=sqs next-due probe and a
// doorbell-driven claim against real Postgres, through the real PostgREST and
// the production adapters.
import { doorbellLaneFor, parseDoorbellMessage } from "@repo/queue";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	claimNextOutboxJobLeaseFromSupabase,
	claimNextRealtimeOutboxJobLeaseFromSupabase,
	getNextOutboxDueAtFromSupabase,
} from "../src/adapters/outbox-lease";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

const pool = createPool(5);
const rest = createRestClient("service_role");
let ws: SeededWorkspace;

const isoMs = (value: Date | string | number) => new Date(value).toISOString();

/** Inserts one job; offsets are seconds relative to the database's now(). */
const insertJob = async (input: {
	readonly status: string;
	readonly scheduledInS: number;
	readonly retryAfterInS?: number | null;
	readonly jobType?: string;
	readonly payload?: Record<string, unknown>;
}) => {
	const result = await pool.query<{
		id: string;
		job_type: string;
		created_at: Date;
		scheduled_at: Date;
		retry_after: Date | null;
	}>(
		`insert into public.outbox_jobs (workspace_id, job_type, status, payload, scheduled_at, retry_after)
		 values ($1, $2, $3::public.outbox_job_status, $4::jsonb,
		         date_trunc('milliseconds', now() + make_interval(secs => $5)),
		         case when $6::double precision is null then null
		              else date_trunc('milliseconds', now() + make_interval(secs => $6)) end)
		 returning id, job_type, created_at, scheduled_at, retry_after`,
		[
			ws.workspaceId,
			input.jobType ?? "template.sync",
			input.status,
			JSON.stringify(input.payload ?? {}),
			input.scheduledInS,
			input.retryAfterInS ?? null,
		],
	);
	return result.rows[0];
};

/** The SQL truth the adapter must match: the claim pickers' eligibility. */
const sqlNextDue = async (): Promise<string | null> => {
	const result = await pool.query<{ due: Date | null }>(
		`select least(
		   (select min(scheduled_at) from public.outbox_jobs where status = 'pending'),
		   (select min(greatest(scheduled_at, retry_after)) from public.outbox_jobs where status = 'rate_limited')
		 ) as due`,
	);
	const due = result.rows[0]?.due;
	return due ? isoMs(due) : null;
};

beforeAll(async () => {
	const ready = await pool.query(
		"select to_regprocedure('public.claim_next_realtime_outbox_job_leased(uuid,integer)') as fn",
	);
	expect(ready.rows[0].fn, "lease migration replayed").not.toBeNull();
	// The probe is global (no workspace filter): the other suites drop their
	// workspaces (cascade) when they finish, so no waiting job may be left.
	const leftovers = await pool.query<{ n: number }>(
		"select count(*)::int as n from public.outbox_jobs where status in ('pending', 'rate_limited')",
	);
	expect(leftovers.rows[0].n, "no pending/rate-limited jobs before").toBe(0);
	ws = await seedWorkspace(pool);
});

beforeEach(async () => {
	await pool.query("delete from public.outbox_jobs where workspace_id = $1", [
		ws.workspaceId,
	]);
});

afterAll(async () => {
	if (ws) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
});

describe("getNextOutboxDueAt (real Postgres + PostgREST)", () => {
	it("returns the earliest claimable instant: pending scheduled_at, rate_limited greatest(scheduled_at, retry_after); cancelled/completed/running/dead_letter ignored", async () => {
		// Nothing waiting, only finished or running rows (some due long ago).
		for (const status of ["cancelled", "completed", "dead_letter", "running"]) {
			await insertJob({ status, scheduledInS: -3_600 });
		}
		expect(await getNextOutboxDueAtFromSupabase(rest)).toBeNull();
		expect(await sqlNextDue()).toBeNull();

		// A pending job 10 min ahead.
		const future = await insertJob({ status: "pending", scheduledInS: 600 });
		expect(await getNextOutboxDueAtFromSupabase(rest)).toBe(
			isoMs(future.scheduled_at),
		);

		// A rate-limited job claimable at its retry_after (5 min), after its
		// scheduled_at (2 min ago).
		const limited = await insertJob({
			status: "rate_limited",
			scheduledInS: -120,
			retryAfterInS: 300,
		});
		expect(await getNextOutboxDueAtFromSupabase(rest)).toBe(
			isoMs(limited.retry_after ?? 0),
		);

		// greatest(): retry_after (1 min) before scheduled_at (3 min) → 3 min.
		const scheduledLater = await insertJob({
			status: "rate_limited",
			scheduledInS: 180,
			retryAfterInS: 60,
		});
		expect(await getNextOutboxDueAtFromSupabase(rest)).toBe(
			isoMs(scheduledLater.scheduled_at),
		);
		expect(await getNextOutboxDueAtFromSupabase(rest)).toBe(await sqlNextDue());

		// A pending job due a minute ago: due now.
		const past = await insertJob({ status: "pending", scheduledInS: -60 });
		const due = await getNextOutboxDueAtFromSupabase(rest);
		expect(due).toBe(isoMs(past.scheduled_at));
		expect(Date.parse(due ?? "")).toBeLessThan(Date.now());
		expect(due).toBe(await sqlNextDue());
	});

	it("an aborted signal (the sweep's probe timeout) fails the probe instead of answering", async () => {
		await insertJob({ status: "pending", scheduledInS: -1 });
		const controller = new AbortController();
		controller.abort(new Error("next-due probe timed out"));
		await expect(
			getNextOutboxDueAtFromSupabase(rest, { signal: controller.signal }),
		).rejects.toThrow(/next due outbox job/);
		expect(await getNextOutboxDueAtFromSupabase(rest)).not.toBeNull();
	});

	it("the probe claims nothing and locks nothing", async () => {
		const job = await insertJob({ status: "pending", scheduledInS: -1 });
		for (let i = 0; i < 3; i++) await getNextOutboxDueAtFromSupabase(rest);
		const row = await pool.query<{
			status: string;
			attempt_count: number;
			lease_token: string | null;
		}>(
			"select status, attempt_count, lease_token from public.outbox_jobs where id = $1",
			[job.id],
		);
		expect(row.rows[0]).toEqual({
			status: "pending",
			attempt_count: 0,
			lease_token: null,
		});
	});
});

describe("doorbell → claim through the real leased pickers", () => {
	it("a realtime doorbell is claimed by claim_next_realtime_outbox_job_leased, a bulk one by claim_next_outbox_job_leased, each with a lease token", async () => {
		const realtime = await insertJob({
			status: "pending",
			scheduledInS: -1,
			jobType: "message.dispatch",
			payload: { sendMode: "text" },
		});
		const bulk = await insertJob({
			status: "pending",
			scheduledInS: -1,
			jobType: "template.sync",
		});
		expect(await getNextOutboxDueAtFromSupabase(rest)).not.toBeNull();

		// What the Q1 publisher sends after commit, as the worker parses it.
		const ring = (job: typeof realtime, payload: Record<string, unknown>) =>
			parseDoorbellMessage(
				JSON.stringify({
					jobId: job.id,
					kind: job.job_type,
					lane: doorbellLaneFor({ jobType: job.job_type, payload }),
					workspaceId: ws.workspaceId,
					enqueuedAt: isoMs(job.created_at),
				}),
			);
		const realtimeBell = ring(realtime, { sendMode: "text" });
		const bulkBell = ring(bulk, {});
		expect(realtimeBell?.lane).toBe("realtime");
		expect(bulkBell?.lane).toBe("bulk");

		// realtime → the realtime-lane picker; bulk → the general picker.
		const first = await claimNextRealtimeOutboxJobLeaseFromSupabase(rest, {
			workspaceId: ws.workspaceId,
			leaseSeconds: 60,
		});
		expect(first?.job.id).toBe(realtimeBell?.jobId);
		expect(first?.leaseToken).toMatch(/^[0-9a-f-]{36}$/);
		// The realtime picker never takes the bulk job.
		expect(
			await claimNextRealtimeOutboxJobLeaseFromSupabase(rest, {
				workspaceId: ws.workspaceId,
				leaseSeconds: 60,
			}),
		).toBeNull();
		const second = await claimNextOutboxJobLeaseFromSupabase(rest, {
			workspaceId: ws.workspaceId,
			leaseSeconds: 60,
		});
		expect(second?.job.id).toBe(bulkBell?.jobId);
		expect(second?.leaseToken).toMatch(/^[0-9a-f-]{36}$/);
		expect(second?.leaseToken).not.toBe(first?.leaseToken);

		const rows = await pool.query<{ status: string; leased: boolean }>(
			"select status, lease_token is not null and lease_expires_at > now() as leased from public.outbox_jobs where workspace_id = $1",
			[ws.workspaceId],
		);
		expect(rows.rows).toEqual([
			{ status: "running", leased: true },
			{ status: "running", leased: true },
		]);
		// Running jobs are not waiting: the probe sees nothing due again.
		expect(await getNextOutboxDueAtFromSupabase(rest)).toBeNull();
		// A stale (late or duplicate) doorbell only costs an empty claim.
		expect(
			await claimNextOutboxJobLeaseFromSupabase(rest, {
				workspaceId: ws.workspaceId,
				leaseSeconds: 60,
			}),
		).toBeNull();
	});
});
