import { describe, expect, test } from "vitest";
import { classifyJobError, decideFailure } from "./retry-policy";
import { parseWorkerRuntimeConfig } from "./worker-config";

describe("worker runtime config", () => {
	test("defaults: drain on, 1 s -> 2 s idle backoff, 90 s shutdown grace, 2 min lease, health on 8080, stale-send valve off", () => {
		expect(parseWorkerRuntimeConfig({})).toEqual({
			drainEnabled: true,
			idleBackoffMinMs: 1_000,
			idleBackoffMaxMs: 2_000,
			shutdownGraceMs: 90_000,
			leaseMs: 120_000,
			leaseHeartbeatMs: 30_000,
			leaseSweepIntervalMs: 60_000,
			healthPort: 8080,
			healthStaleMs: 120_000,
			maxRateLimitRetries: 30,
			retryDeadlineMs: 172_800_000,
			sendRetryDeadlineMs: 86_400_000,
			maxSendJobAgeMs: null,
		});
	});

	test("WORKER_MAX_SEND_JOB_AGE_MS is off unless set", () => {
		expect(
			parseWorkerRuntimeConfig({ WORKER_MAX_SEND_JOB_AGE_MS: "" })
				.maxSendJobAgeMs,
		).toBeNull();
		expect(
			parseWorkerRuntimeConfig({ WORKER_MAX_SEND_JOB_AGE_MS: "21600000" })
				.maxSendJobAgeMs,
		).toBe(21_600_000);
		expect(() =>
			parseWorkerRuntimeConfig({ WORKER_MAX_SEND_JOB_AGE_MS: "6h" }),
		).toThrow(/WORKER_MAX_SEND_JOB_AGE_MS/);
	});

	test("reads overrides and keeps the heartbeat inside the lease", () => {
		const config = parseWorkerRuntimeConfig({
			WORKER_DRAIN_ENABLED: "false",
			WORKER_SHUTDOWN_GRACE_MS: "60000",
			WORKER_LEASE_MS: "20000",
			WORKER_LEASE_HEARTBEAT_MS: "50000",
			WORKER_HEALTH_PORT: "9090",
			WORKER_HEALTH_STALE_MS: "45000",
			WORKER_IDLE_BACKOFF_MIN_MS: "250",
			WORKER_IDLE_BACKOFF_MAX_MS: "100",
		});
		expect(config).toMatchObject({
			drainEnabled: false,
			shutdownGraceMs: 60_000,
			leaseMs: 20_000,
			leaseHeartbeatMs: 10_000,
			healthPort: 9090,
			healthStaleMs: 45_000,
			idleBackoffMinMs: 250,
			idleBackoffMaxMs: 250,
		});
	});

	test("rejects invalid values instead of silently using them", () => {
		expect(() =>
			parseWorkerRuntimeConfig({ WORKER_SHUTDOWN_GRACE_MS: "soon" }),
		).toThrow(/WORKER_SHUTDOWN_GRACE_MS/);
		expect(() =>
			parseWorkerRuntimeConfig({ WORKER_HEALTH_PORT: "70000" }),
		).toThrow(/WORKER_HEALTH_PORT/);
		expect(() =>
			parseWorkerRuntimeConfig({ WORKER_DRAIN_ENABLED: "maybe" }),
		).toThrow(/WORKER_DRAIN_ENABLED/);
	});

	test("ignores Railway-only variables", () => {
		expect(
			parseWorkerRuntimeConfig({
				RAILWAY_DEPLOYMENT_ID: "x",
				RAILWAY_ENVIRONMENT_NAME: "production",
			}),
		).toEqual(parseWorkerRuntimeConfig({}));
	});
});

describe("job error classification", () => {
	test("Meta rate-limit codes keep their legacy backoff windows", () => {
		expect(
			classifyJobError(
				Object.assign(new Error("x"), { metaRateLimitCode: 131056 }),
			),
		).toEqual({ kind: "rate_limited", code: 131056, delayMs: 60_000 });
		expect(
			classifyJobError(
				Object.assign(new Error("x"), { metaRateLimitCode: 131042 }),
			),
		).toEqual({ kind: "rate_limited", code: 131042, delayMs: 300_000 });
		expect(
			classifyJobError(
				Object.assign(new Error("x"), {
					metaRateLimitCode: 131049,
					retryAfterMs: 5_000,
				}),
			),
		).toEqual({ kind: "rate_limited", code: 131049, delayMs: 5_000 });
	});

	test("unsupported job types and errors marked nonRetryable are not retried", () => {
		expect(
			classifyJobError(new Error("unsupported outbox job type: x.y")),
		).toEqual({
			kind: "non_retryable",
			reason: "unsupported_job_type",
		});
		expect(
			classifyJobError(
				Object.assign(new Error("payment"), { nonRetryable: true }),
			),
		).toEqual({ kind: "non_retryable", reason: "marked_non_retryable" });
		expect(classifyJobError(new Error("socket hang up"))).toEqual({
			kind: "retryable",
		});
		expect(classifyJobError("not an error")).toEqual({ kind: "retryable" });
	});
});

describe("failure decision", () => {
	const policy = parseWorkerRuntimeConfig({});
	const nowMs = Date.parse("2026-11-16T10:00:00.000Z");
	const base = {
		jobType: "template.sync",
		attemptCount: 1,
		maxAttempts: 10,
		rateLimitCount: 0,
		nowMs,
		policy,
	};

	test("retryable failures back off 30 s * 2^(n-1), capped at 30 min", () => {
		expect(decideFailure({ ...base, failure: { kind: "retryable" } })).toEqual({
			outcome: "retry",
			delayMs: 30_000,
			retryAt: "2026-11-16T10:00:30.000Z",
			retryDeadlineAt: "2026-11-18T10:00:00.000Z",
		});
		expect(
			decideFailure({
				...base,
				attemptCount: 9,
				failure: { kind: "retryable" },
			}),
		).toMatchObject({ outcome: "retry", delayMs: 1_800_000 });
	});

	test("max attempts, rate-limit cap, deadline and non-retryable errors dead-letter", () => {
		expect(
			decideFailure({
				...base,
				attemptCount: 10,
				failure: { kind: "retryable" },
			}),
		).toEqual({ outcome: "dead_letter", reason: "max_attempts" });
		expect(
			decideFailure({
				...base,
				rateLimitCount: 30,
				failure: { kind: "rate_limited", code: 131056, delayMs: 60_000 },
			}),
		).toEqual({ outcome: "dead_letter", reason: "rate_limit_cap" });
		expect(
			decideFailure({
				...base,
				retryDeadlineAt: "2026-11-16T10:00:59.000Z",
				failure: { kind: "rate_limited", code: 131056, delayMs: 60_000 },
			}),
		).toEqual({ outcome: "dead_letter", reason: "retry_deadline" });
		expect(
			decideFailure({
				...base,
				failure: { kind: "non_retryable", reason: "unsupported_job_type" },
			}),
		).toEqual({ outcome: "dead_letter", reason: "non_retryable" });
	});

	test("rate limits do not consume attempts: max attempts already reached still retries", () => {
		expect(
			decideFailure({
				...base,
				jobType: "message.dispatch",
				attemptCount: 10,
				rateLimitCount: 5,
				failure: { kind: "rate_limited", code: 131056, delayMs: 60_000 },
			}),
		).toEqual({
			outcome: "rate_limited",
			code: 131056,
			delayMs: 60_000,
			rateLimitCount: 6,
			retryAt: "2026-11-16T10:01:00.000Z",
			retryDeadlineAt: "2026-11-17T10:00:00.000Z",
		});
	});
});
