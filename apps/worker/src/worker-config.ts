/**
 * BORD-1089 worker runtime settings (drain loop, shutdown, leases, health,
 * retry policy). Parsed from the environment, worker-local so the shared
 * WorkerEnv schema in @repo/domain stays unchanged. Every variable is
 * optional; nothing here depends on a hosting provider (Railway variables are
 * ignored).
 *
 * BORD-1091 (ADR Q §3.3, §5): WORKER_DISPATCH=poll|sqs (default poll = the
 * drain loop below, unchanged). `sqs` parks idle loops and wakes them on SQS
 * doorbells plus the next-due sweep; it needs drain mode and
 * OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE, and a bad setting fails startup so the
 * ECS deployment circuit breaker rolls back.
 */
import { resolveDoorbellQueueUrl } from "@repo/queue";

export type WorkerDispatchMode = "poll" | "sqs";

export type WorkerRuntimeConfig = {
	/** poll (default): idle loops poll the claim RPC. sqs: doorbells + sweep. */
	readonly dispatch: WorkerDispatchMode;
	/** sqs mode: next-due probe period (WORKER_SWEEP_INTERVAL_MS). */
	readonly sweepIntervalMs: number;
	/** sqs mode: `https://sqs.<region>.amazonaws.com/<account>/…{lane}…`; null in poll mode. */
	readonly doorbellQueueUrlTemplate: string | null;
	/** false restores the legacy loop: sleep WORKER_POLL_INTERVAL_MS after every cycle. */
	readonly drainEnabled: boolean;
	/** First idle wait after an empty claim; doubles per empty claim. */
	readonly idleBackoffMinMs: number;
	/** Cap of the idle wait. One poller per lane, so idle claims ≈ 1 / this per lane. */
	readonly idleBackoffMaxMs: number;
	/** SIGTERM/SIGINT: how long in-flight jobs may finish before exit. */
	readonly shutdownGraceMs: number;
	readonly leaseMs: number;
	readonly leaseHeartbeatMs: number;
	readonly leaseSweepIntervalMs: number;
	readonly healthPort: number;
	readonly healthStaleMs: number;
	/** Rate-limit bounces allowed before a job is dead-lettered. */
	readonly maxRateLimitRetries: number;
	/** Retry window opened by the first retryable failure / rate limit. */
	readonly retryDeadlineMs: number;
	/** Retry window for customer-visible sends (message / reaction dispatch). */
	readonly sendRetryDeadlineMs: number;
	/**
	 * Optional safety valve (off when null): send and campaign-dispatch jobs
	 * whose age at claim, measured from max(created_at, scheduled_at), exceeds
	 * this are dead-lettered ('stale_at_claim') instead of executed.
	 */
	readonly maxSendJobAgeMs: number | null;
};

type RawEnv = Readonly<Record<string, string | undefined>>;

const readInt = (
	raw: RawEnv,
	name: string,
	fallback: number,
	bounds: { readonly min: number; readonly max: number },
): number => {
	const value = raw[name]?.trim();
	if (value === undefined || value === "") return fallback;
	if (!/^\d+$/.test(value)) {
		throw new Error(`Invalid ${name}: expected a non-negative integer`);
	}
	const parsed = Number.parseInt(value, 10);
	if (parsed < bounds.min || parsed > bounds.max) {
		throw new Error(
			`Invalid ${name}: expected ${bounds.min}..${bounds.max}, got ${parsed}`,
		);
	}
	return parsed;
};

const readBool = (raw: RawEnv, name: string, fallback: boolean): boolean => {
	const value = raw[name]?.trim().toLowerCase();
	if (value === undefined || value === "") return fallback;
	if (["1", "true", "yes", "on"].includes(value)) return true;
	if (["0", "false", "no", "off"].includes(value)) return false;
	throw new Error(`Invalid ${name}: expected true or false`);
};

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

const readDispatchMode = (raw: RawEnv): WorkerDispatchMode => {
	const value = raw.WORKER_DISPATCH?.trim().toLowerCase();
	if (value === undefined || value === "" || value === "poll") return "poll";
	if (value === "sqs") return "sqs";
	throw new Error("Invalid WORKER_DISPATCH: expected poll or sqs");
};

const readDoorbellQueueUrlTemplate = (raw: RawEnv): string => {
	const template = raw.OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE?.trim() ?? "";
	if (!template) {
		throw new Error(
			"WORKER_DISPATCH=sqs requires OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE",
		);
	}
	// Validates the template for every lane; the message names the setting
	// and the expected shape, never the configured value.
	resolveDoorbellQueueUrl(template, "realtime");
	return template;
};

export const parseWorkerRuntimeConfig = (
	raw: RawEnv = process.env,
): WorkerRuntimeConfig => {
	const dispatch = readDispatchMode(raw);
	const drainEnabled = readBool(raw, "WORKER_DRAIN_ENABLED", true);
	if (dispatch === "sqs" && !drainEnabled) {
		throw new Error(
			"WORKER_DISPATCH=sqs requires the drain loop (WORKER_DRAIN_ENABLED must not be false)",
		);
	}
	const sweepIntervalMs = readInt(raw, "WORKER_SWEEP_INTERVAL_MS", 60_000, {
		min: 30_000,
		max: 15 * 60_000,
	});
	const doorbellQueueUrlTemplate =
		dispatch === "sqs" ? readDoorbellQueueUrlTemplate(raw) : null;
	const idleBackoffMinMs = readInt(raw, "WORKER_IDLE_BACKOFF_MIN_MS", 1_000, {
		min: 10,
		max: 60_000,
	});
	const leaseMs = readInt(raw, "WORKER_LEASE_MS", 120_000, {
		min: 10_000,
		max: 60 * 60_000,
	});
	const leaseHeartbeatMs = readInt(
		raw,
		"WORKER_LEASE_HEARTBEAT_MS",
		Math.floor(leaseMs / 4),
		{ min: 1_000, max: 60 * 60_000 },
	);
	return {
		dispatch,
		sweepIntervalMs,
		doorbellQueueUrlTemplate,
		drainEnabled,
		idleBackoffMinMs,
		idleBackoffMaxMs: Math.max(
			idleBackoffMinMs,
			// 2 s cap: inbox/send pickup latency matters more than idle claim
			// rate (~0.5 claims/s per lane when idle).
			readInt(raw, "WORKER_IDLE_BACKOFF_MAX_MS", 2_000, {
				min: 10,
				max: 5 * 60_000,
			}),
		),
		shutdownGraceMs: readInt(raw, "WORKER_SHUTDOWN_GRACE_MS", 90_000, {
			min: 0,
			max: 15 * 60_000,
		}),
		leaseMs,
		// A heartbeat slower than half the lease risks expiring a live job.
		leaseHeartbeatMs: Math.min(leaseHeartbeatMs, Math.floor(leaseMs / 2)),
		leaseSweepIntervalMs: readInt(
			raw,
			"WORKER_LEASE_SWEEP_INTERVAL_MS",
			60_000,
			{
				min: 1_000,
				max: 60 * 60_000,
			},
		),
		healthPort: readInt(raw, "WORKER_HEALTH_PORT", 8080, {
			min: 0,
			max: 65_535,
		}),
		healthStaleMs: readInt(raw, "WORKER_HEALTH_STALE_MS", 120_000, {
			min: 1_000,
			max: 60 * 60_000,
		}),
		maxRateLimitRetries: readInt(raw, "WORKER_MAX_RATE_LIMIT_RETRIES", 30, {
			min: 0,
			max: 100_000,
		}),
		retryDeadlineMs: readInt(raw, "WORKER_RETRY_DEADLINE_MS", 2 * DAY_MS, {
			min: 60_000,
			max: 30 * DAY_MS,
		}),
		sendRetryDeadlineMs: readInt(raw, "WORKER_SEND_RETRY_DEADLINE_MS", DAY_MS, {
			min: 60_000,
			max: 30 * DAY_MS,
		}),
		maxSendJobAgeMs: raw.WORKER_MAX_SEND_JOB_AGE_MS?.trim()
			? readInt(raw, "WORKER_MAX_SEND_JOB_AGE_MS", 0, {
					min: 60_000,
					max: 30 * DAY_MS,
				})
			: null,
	};
};
