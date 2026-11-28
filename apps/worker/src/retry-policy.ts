/**
 * BORD-1089 retry policy (WRK-07, WRK-21).
 *
 * - Real attempts and rate-limit bounces are counted separately: a rate limit
 *   refunds the claim's attempt (fail_outbox_job_leased) and is bounded by its
 *   own cap instead of max_attempts.
 * - The first retryable failure or rate limit opens a retry window
 *   (retry_deadline_at). A retry that would land after it dead-letters.
 * - Max attempts, the rate-limit cap, the deadline and non-retryable errors all
 *   end in the terminal 'dead_letter' state with the last error recorded.
 * - Unsupported job types (the handler's "unsupported outbox job type" error)
 *   are non-retryable, so they dead-letter on their first claim.
 *
 * Error classes are read from the error object only; the send handlers own the
 * Meta code mapping (BORD-1093) and tag errors with `metaRateLimitCode`
 * (optional `retryAfterMs`) or `nonRetryable: true`. A `metaErrorClass:
 * "backoff"` error with `retryAfterMs` (quality throttles, MM API template
 * still syncing) retries no sooner than that hint: the delay is
 * max(30 s·2ⁿ backoff, retryAfterMs), still bounded by attempts and deadline.
 */
import type { WorkerRuntimeConfig } from "./worker-config";

export type JobFailureClass =
	| {
			readonly kind: "rate_limited";
			readonly code: number;
			readonly delayMs: number;
	  }
	| { readonly kind: "non_retryable"; readonly reason: string }
	| {
			readonly kind: "retryable";
			/** Meta's retry hint for backoff-class errors: never retry sooner. */
			readonly minDelayMs?: number;
	  };

export type DeadLetterReason =
	| "max_attempts"
	| "rate_limit_cap"
	| "retry_deadline"
	| "non_retryable"
	| "stale_at_claim";

/**
 * Job types guarded by the optional WORKER_MAX_SEND_JOB_AGE_MS valve: sending
 * these long after they were due would surprise customers.
 */
export const STALE_GUARDED_JOB_TYPES: ReadonlySet<string> = new Set([
	"message.dispatch",
	"message.reaction.dispatch",
	"campaign.dispatch",
]);

/**
 * Age of a job at claim time, measured from when it became due
 * (max(created_at, scheduled_at)), so a send scheduled days ahead is not
 * considered stale the moment it becomes due. null when timestamps are invalid.
 */
export const jobAgeAtClaimMs = (
	job: { readonly createdAt: string; readonly scheduledAt: string },
	nowMs: number,
): number | null => {
	const createdMs = Date.parse(job.createdAt);
	const scheduledMs = Date.parse(job.scheduledAt);
	const dueMs = Math.max(
		Number.isFinite(createdMs) ? createdMs : Number.NEGATIVE_INFINITY,
		Number.isFinite(scheduledMs) ? scheduledMs : Number.NEGATIVE_INFINITY,
	);
	return Number.isFinite(dueMs) ? Math.max(0, nowMs - dueMs) : null;
};

export type FailureDecision =
	| {
			readonly outcome: "retry";
			readonly delayMs: number;
			readonly retryAt: string;
			readonly retryDeadlineAt: string;
	  }
	| {
			readonly outcome: "rate_limited";
			readonly code: number;
			readonly delayMs: number;
			readonly rateLimitCount: number;
			readonly retryAt: string;
			readonly retryDeadlineAt: string;
	  }
	| { readonly outcome: "dead_letter"; readonly reason: DeadLetterReason };

export type RetryPolicyConfig = Pick<
	WorkerRuntimeConfig,
	"maxRateLimitRetries" | "retryDeadlineMs" | "sendRetryDeadlineMs"
>;

const UNSUPPORTED_JOB_TYPE_PREFIX = "unsupported outbox job type:";

/** Customer-visible sends: a reply delivered a day late is worse than none. */
const CUSTOMER_VISIBLE_SEND_JOB_TYPES: ReadonlySet<string> = new Set([
	"message.dispatch",
	"message.reaction.dispatch",
]);

const RETRY_BACKOFF_BASE_MS = 30_000;
const RETRY_BACKOFF_MAX_MS = 30 * 60_000;
// Legacy windows (BORD-291): 131042 → 5 min, any other Meta rate limit → 1 min.
const RATE_LIMIT_DELAY_MS = 60_000;
const RATE_LIMIT_131042_DELAY_MS = 5 * 60_000;

export const retryBackoffMs = (attemptCount: number): number =>
	Math.min(
		RETRY_BACKOFF_BASE_MS * 2 ** Math.max(attemptCount - 1, 0),
		RETRY_BACKOFF_MAX_MS,
	);

export const retryDeadlineWindowMs = (
	jobType: string,
	policy: RetryPolicyConfig,
): number =>
	CUSTOMER_VISIBLE_SEND_JOB_TYPES.has(jobType)
		? policy.sendRetryDeadlineMs
		: policy.retryDeadlineMs;

export const classifyJobError = (error: unknown): JobFailureClass => {
	if (error !== null && typeof error === "object") {
		const record = error as Record<string, unknown>;
		if (typeof record.metaRateLimitCode === "number") {
			const code = record.metaRateLimitCode;
			const override =
				typeof record.retryAfterMs === "number" && record.retryAfterMs > 0
					? record.retryAfterMs
					: null;
			return {
				kind: "rate_limited",
				code,
				delayMs:
					override ??
					(code === 131042 ? RATE_LIMIT_131042_DELAY_MS : RATE_LIMIT_DELAY_MS),
			};
		}
		if (record.nonRetryable === true) {
			return { kind: "non_retryable", reason: "marked_non_retryable" };
		}
		if (
			record.metaErrorClass === "backoff" &&
			typeof record.retryAfterMs === "number" &&
			record.retryAfterMs > 0
		) {
			return { kind: "retryable", minDelayMs: record.retryAfterMs };
		}
	}
	if (
		error instanceof Error &&
		error.message.startsWith(UNSUPPORTED_JOB_TYPE_PREFIX)
	) {
		return { kind: "non_retryable", reason: "unsupported_job_type" };
	}
	return { kind: "retryable" };
};

export const decideFailure = (input: {
	readonly jobType: string;
	/** Includes the attempt that just failed. */
	readonly attemptCount: number;
	readonly maxAttempts: number;
	/** Rate-limit bounces before this one. */
	readonly rateLimitCount: number;
	readonly retryDeadlineAt?: string;
	readonly failure: JobFailureClass;
	readonly nowMs: number;
	readonly policy: RetryPolicyConfig;
}): FailureDecision => {
	const { failure, nowMs } = input;
	if (failure.kind === "non_retryable") {
		return { outcome: "dead_letter", reason: "non_retryable" };
	}

	const storedDeadlineMs = input.retryDeadlineAt
		? Date.parse(input.retryDeadlineAt)
		: Number.NaN;
	const deadlineMs = Number.isFinite(storedDeadlineMs)
		? storedDeadlineMs
		: nowMs + retryDeadlineWindowMs(input.jobType, input.policy);
	const retryDeadlineAt = new Date(deadlineMs).toISOString();

	if (failure.kind === "rate_limited") {
		const rateLimitCount = input.rateLimitCount + 1;
		if (rateLimitCount > input.policy.maxRateLimitRetries) {
			return { outcome: "dead_letter", reason: "rate_limit_cap" };
		}
		if (nowMs + failure.delayMs > deadlineMs) {
			return { outcome: "dead_letter", reason: "retry_deadline" };
		}
		return {
			outcome: "rate_limited",
			code: failure.code,
			delayMs: failure.delayMs,
			rateLimitCount,
			retryAt: new Date(nowMs + failure.delayMs).toISOString(),
			retryDeadlineAt,
		};
	}

	if (input.attemptCount >= input.maxAttempts) {
		return { outcome: "dead_letter", reason: "max_attempts" };
	}
	const delayMs = Math.max(
		retryBackoffMs(input.attemptCount),
		failure.minDelayMs ?? 0,
	);
	if (nowMs + delayMs > deadlineMs) {
		return { outcome: "dead_letter", reason: "retry_deadline" };
	}
	return {
		outcome: "retry",
		delayMs,
		retryAt: new Date(nowMs + delayMs).toISOString(),
		retryDeadlineAt,
	};
};
