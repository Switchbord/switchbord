/**
 * BORD-1089: fenced outbox leases.
 *
 * Thin adapters over the additive RPCs in
 * supabase/migrations/20261116120001_outbox_fenced_leases.sql. A claim returns
 * a lease token; complete / fail / heartbeat succeed only while the caller
 * still holds that token and return null otherwise (fail closed), so a worker
 * whose lease expired and was re-claimed can never complete or fail the job a
 * second time. The legacy claim/complete/fail helpers in ./outbox.ts are kept
 * unchanged for code deployed before the migration.
 */
import type { OutboxJob } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";
import { createAdminClient } from "../admin-client";
import { mapOutboxRow } from "./shared";

export type OutboxJobLease = {
	readonly job: OutboxJob;
	readonly leaseToken: string;
	readonly leaseExpiresAt: string;
	/** Rate-limit bounces so far (`outbox_jobs.attempts`). */
	readonly rateLimitCount: number;
	/** Set on the first retryable failure / rate limit; retries stop after it. */
	readonly retryDeadlineAt?: string;
};

export type OutboxLeaseFailureOutcome =
	| "retry"
	| "rate_limited"
	| "dead_letter";

export type DeadLetterOutboxJob = {
	readonly jobId: string;
	readonly workspaceId: string;
	readonly jobType: string;
	readonly attemptCount: number;
	readonly maxAttempts: number;
	readonly rateLimitCount: number;
	readonly createdAt: string;
	readonly finishedAt: string | null;
	readonly retryDeadlineAt: string | null;
	readonly lastError: string | null;
};

type LeasedOutboxRow = Row<"outbox_jobs"> & {
	readonly lease_token?: string | null;
	readonly lease_expires_at?: string | null;
	readonly retry_deadline_at?: string | null;
};

type RpcResult = {
	readonly data: unknown;
	readonly error: { readonly message: string } | null;
};

// The lease RPCs are additive and not yet in the generated Supabase types
// (migrate-before-worker rollout), so call them through a narrow shim.
type LeaseRpcClient = {
	rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
};

const rpc = (
	admin: SupabaseClient<Database>,
	fn: string,
	args: Record<string, unknown>,
): PromiseLike<RpcResult> => (admin as unknown as LeaseRpcClient).rpc(fn, args);

const firstRow = (data: unknown): LeasedOutboxRow | null =>
	Array.isArray(data) && data.length > 0 ? (data[0] as LeasedOutboxRow) : null;

const toLease = (row: LeasedOutboxRow): OutboxJobLease => {
	if (!row.lease_token || !row.lease_expires_at) {
		// A running row without a token can only be recovered by the lease
		// sweep; never process it unfenced.
		throw new Error(`claimed outbox job ${row.id} without a lease token`);
	}
	return {
		job: mapOutboxRow(row),
		leaseToken: row.lease_token,
		leaseExpiresAt: row.lease_expires_at,
		rateLimitCount: typeof row.attempts === "number" ? row.attempts : 0,
		retryDeadlineAt: row.retry_deadline_at ?? undefined,
	};
};

const nonEmpty = (values?: readonly string[]) =>
	values && values.length > 0 ? [...values] : undefined;

export type ClaimOutboxJobLeaseInput = {
	readonly workspaceId?: string;
	readonly excludeJobTypes?: readonly string[];
	readonly includeJobTypes?: readonly string[];
	readonly leaseSeconds: number;
};

export const claimNextOutboxJobLeaseFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: ClaimOutboxJobLeaseInput,
): Promise<OutboxJobLease | null> => {
	const exclude = nonEmpty(input.excludeJobTypes);
	const include = nonEmpty(input.includeJobTypes);
	const result = await rpc(admin, "claim_next_outbox_job_leased", {
		...(input.workspaceId ? { p_workspace_id: input.workspaceId } : {}),
		...(exclude ? { p_exclude_job_types: exclude } : {}),
		...(include ? { p_include_job_types: include } : {}),
		p_lease_seconds: input.leaseSeconds,
	});
	if (result.error) {
		throw new Error(`claim next outbox job lease: ${result.error.message}`);
	}
	const row = firstRow(result.data);
	return row ? toLease(row) : null;
};

export const claimNextRealtimeOutboxJobLeaseFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId?: string; readonly leaseSeconds: number },
): Promise<OutboxJobLease | null> => {
	const result = await rpc(admin, "claim_next_realtime_outbox_job_leased", {
		...(input.workspaceId ? { p_workspace_id: input.workspaceId } : {}),
		p_lease_seconds: input.leaseSeconds,
	});
	if (result.error) {
		throw new Error(
			`claim next realtime outbox job lease: ${result.error.message}`,
		);
	}
	const row = firstRow(result.data);
	return row ? toLease(row) : null;
};

export type OutboxLeaseRef = {
	readonly jobId: string;
	readonly leaseToken: string;
};

/** Returns the new lease expiry, or null when the lease is no longer held. */
export const heartbeatOutboxJobLeaseInSupabase = async (
	admin: SupabaseClient<Database>,
	input: OutboxLeaseRef & { readonly leaseSeconds: number },
): Promise<string | null> => {
	const result = await rpc(admin, "heartbeat_outbox_job_lease", {
		p_job_id: input.jobId,
		p_lease_token: input.leaseToken,
		p_lease_seconds: input.leaseSeconds,
	});
	if (result.error) {
		throw new Error(`heartbeat outbox job lease: ${result.error.message}`);
	}
	return typeof result.data === "string" ? result.data : null;
};

/** Returns null when the lease was lost: the caller must not count it done. */
export const completeOutboxJobLeaseInSupabase = async (
	admin: SupabaseClient<Database>,
	input: OutboxLeaseRef,
): Promise<OutboxJob | null> => {
	const result = await rpc(admin, "complete_outbox_job_leased", {
		p_job_id: input.jobId,
		p_lease_token: input.leaseToken,
	});
	if (result.error) {
		throw new Error(`complete outbox job lease: ${result.error.message}`);
	}
	const row = firstRow(result.data);
	return row ? mapOutboxRow(row) : null;
};

export type FailOutboxJobLeaseInput = OutboxLeaseRef & {
	readonly outcome: OutboxLeaseFailureOutcome;
	readonly errorMessage: string;
	readonly retryAt?: string;
	readonly retryDeadlineAt?: string;
};

/** Returns null when the lease was lost: nothing was written. */
export const failOutboxJobLeaseInSupabase = async (
	admin: SupabaseClient<Database>,
	input: FailOutboxJobLeaseInput,
): Promise<OutboxJob | null> => {
	const result = await rpc(admin, "fail_outbox_job_leased", {
		p_job_id: input.jobId,
		p_lease_token: input.leaseToken,
		p_outcome: input.outcome,
		p_error: input.errorMessage,
		p_retry_at: input.retryAt ?? null,
		p_retry_deadline_at: input.retryDeadlineAt ?? null,
	});
	if (result.error) {
		throw new Error(`fail outbox job lease: ${result.error.message}`);
	}
	const row = firstRow(result.data);
	return row ? mapOutboxRow(row) : null;
};

export const releaseExpiredOutboxLeasesInSupabase = async (
	admin: SupabaseClient<Database>,
	input: { readonly legacyMaxAgeMinutes: number },
): Promise<{ readonly released: number; readonly deadLettered: number }> => {
	const result = await rpc(admin, "release_expired_outbox_leases", {
		p_legacy_max_age: `${input.legacyMaxAgeMinutes} minutes`,
	});
	if (result.error) {
		throw new Error(`release expired outbox leases: ${result.error.message}`);
	}
	const row = (Array.isArray(result.data) ? result.data[0] : null) as {
		readonly released_count?: number;
		readonly dead_lettered_count?: number;
	} | null;
	return {
		released: row?.released_count ?? 0,
		deadLettered: row?.dead_lettered_count ?? 0,
	};
};

// Payload is deliberately not selected: inspection must not leak message
// bodies or contact data.
const DEAD_LETTER_COLUMNS =
	"id, workspace_id, job_type, attempt_count, max_attempts, attempts, created_at, finished_at, retry_deadline_at, last_error";

export const listDeadLetterOutboxJobsFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly limit?: number;
		readonly jobType?: string;
		readonly workspaceId?: string;
	} = {},
): Promise<readonly DeadLetterOutboxJob[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: 'dead_letter' and the lease columns are newer than the generated types
	let query = (admin as any)
		.from("outbox_jobs")
		.select(DEAD_LETTER_COLUMNS)
		.eq("status", "dead_letter");
	if (input.jobType) query = query.eq("job_type", input.jobType);
	if (input.workspaceId) query = query.eq("workspace_id", input.workspaceId);
	const result = await query
		.order("finished_at", { ascending: false })
		.limit(Math.min(Math.max(input.limit ?? 50, 1), 500));
	if (result.error) {
		throw new Error(`list dead-letter outbox jobs: ${result.error.message}`);
	}
	return ((result.data ?? []) as Array<Record<string, unknown>>).map((row) => ({
		jobId: String(row.id),
		workspaceId: String(row.workspace_id),
		jobType: String(row.job_type),
		attemptCount: Number(row.attempt_count ?? 0),
		maxAttempts: Number(row.max_attempts ?? 0),
		rateLimitCount: Number(row.attempts ?? 0),
		createdAt: String(row.created_at),
		finishedAt: (row.finished_at as string | null) ?? null,
		retryDeadlineAt: (row.retry_deadline_at as string | null) ?? null,
		lastError: (row.last_error as string | null) ?? null,
	}));
};

// ─── Admin-client wrappers used by the worker ───────────────────────────────

export const claimNextOutboxJobLease = (input: ClaimOutboxJobLeaseInput) =>
	claimNextOutboxJobLeaseFromSupabase(createAdminClient(), input);

export const claimNextRealtimeOutboxJobLease = (input: {
	readonly workspaceId?: string;
	readonly leaseSeconds: number;
}) => claimNextRealtimeOutboxJobLeaseFromSupabase(createAdminClient(), input);

export const heartbeatOutboxJobLease = (
	input: OutboxLeaseRef & { readonly leaseSeconds: number },
) => heartbeatOutboxJobLeaseInSupabase(createAdminClient(), input);

export const completeOutboxJobLease = (input: OutboxLeaseRef) =>
	completeOutboxJobLeaseInSupabase(createAdminClient(), input);

export const failOutboxJobLease = (input: FailOutboxJobLeaseInput) =>
	failOutboxJobLeaseInSupabase(createAdminClient(), input);

export const releaseExpiredOutboxLeases = (input: {
	readonly legacyMaxAgeMinutes: number;
}) => releaseExpiredOutboxLeasesInSupabase(createAdminClient(), input);

export const listDeadLetterOutboxJobs = (input?: {
	readonly limit?: number;
	readonly jobType?: string;
	readonly workspaceId?: string;
}) => listDeadLetterOutboxJobsFromSupabase(createAdminClient(), input);
