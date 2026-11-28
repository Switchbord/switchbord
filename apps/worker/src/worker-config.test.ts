import { classifyMetaSendError } from "@repo/whatsapp";
import { describe, expect, test } from "vitest";
import { classifyJobError, decideFailure } from "./retry-policy";
import { parseWorkerRuntimeConfig } from "./worker-config";

describe("worker runtime config", () => {
	test("defaults: drain on, 1 s -> 2 s idle backoff, 90 s shutdown grace, 2 min lease, health on 8080, stale-send valve off", () => {
		expect(parseWorkerRuntimeConfig({})).toEqual({
			dispatch: "poll",
			sweepIntervalMs: 60_000,
			doorbellQueueUrlTemplate: null,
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

describe("WORKER_DISPATCH (BORD-1091)", () => {
	const template =
		"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}";

	test("poll is the default and ignores the doorbell template", () => {
		for (const value of [undefined, "", " poll ", "POLL"]) {
			expect(
				parseWorkerRuntimeConfig({
					WORKER_DISPATCH: value,
					OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: "not a url",
				}),
			).toMatchObject({ dispatch: "poll", doorbellQueueUrlTemplate: null });
		}
	});

	test("sqs reads and validates the queue URL template and the sweep interval", () => {
		expect(
			parseWorkerRuntimeConfig({
				WORKER_DISPATCH: "sqs",
				OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: ` ${template} `,
			}),
		).toMatchObject({
			dispatch: "sqs",
			doorbellQueueUrlTemplate: template,
			sweepIntervalMs: 60_000,
			drainEnabled: true,
		});
		expect(
			parseWorkerRuntimeConfig({
				WORKER_DISPATCH: "sqs",
				OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: template,
				WORKER_SWEEP_INTERVAL_MS: "900000",
			}).sweepIntervalMs,
		).toBe(900_000);
		expect(
			parseWorkerRuntimeConfig({ WORKER_SWEEP_INTERVAL_MS: "30000" })
				.sweepIntervalMs,
		).toBe(30_000);
	});

	test("an unknown mode, a missing or bad template, sqs without drain, or a sweep outside 30 s..15 min fail startup", () => {
		expect(() => parseWorkerRuntimeConfig({ WORKER_DISPATCH: "sns" })).toThrow(
			/Invalid WORKER_DISPATCH: expected poll or sqs/,
		);
		expect(() => parseWorkerRuntimeConfig({ WORKER_DISPATCH: "sqs" })).toThrow(
			/requires OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE/,
		);
		const secretLooking = "https://example.com/queue/{lane}?token=s3cr3t";
		let message = "";
		try {
			parseWorkerRuntimeConfig({
				WORKER_DISPATCH: "sqs",
				OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: secretLooking,
			});
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect(message).toMatch(
			/OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE must look like/,
		);
		expect(message).not.toContain("s3cr3t");
		expect(() =>
			parseWorkerRuntimeConfig({
				WORKER_DISPATCH: "sqs",
				OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: template.replace("{lane}", "all"),
			}),
		).toThrow(/OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE/);
		expect(() =>
			parseWorkerRuntimeConfig({
				WORKER_DISPATCH: "sqs",
				OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: template,
				WORKER_DRAIN_ENABLED: "false",
			}),
		).toThrow(/WORKER_DISPATCH=sqs requires the drain loop/);
		for (const value of ["29999", "900001", "1m"]) {
			expect(() =>
				parseWorkerRuntimeConfig({ WORKER_SWEEP_INTERVAL_MS: value }),
			).toThrow(/WORKER_SWEEP_INTERVAL_MS/);
		}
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

	test("backoff-class Meta errors carry their retry hint; transient ones do not", () => {
		// What handleFailedMetaSend throws for 134101 (MM template still syncing).
		const syncing = classifyMetaSendError({ code: 134101, api: "mm" });
		expect(
			classifyJobError(
				Object.assign(new Error("MM API dispatch failed: (#134101)"), {
					metaErrorClass: syncing.errorClass,
					retryAfterMs: syncing.retryAfterMs,
				}),
			),
		).toEqual({ kind: "retryable", minDelayMs: 600_000 });
		expect(
			classifyJobError(
				Object.assign(new Error("x"), {
					metaErrorClass: "transient",
					retryAfterMs: 30_000,
				}),
			),
		).toEqual({ kind: "retryable" });
		expect(
			classifyJobError(
				Object.assign(new Error("x"), {
					metaErrorClass: "backoff",
					retryAfterMs: null,
				}),
			),
		).toEqual({ kind: "retryable" });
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

	test("a backoff hint sets the minimum delay: max(30 s·2ⁿ, retryAfterMs)", () => {
		const send = { ...base, jobType: "message.dispatch" };
		// 134101: 10 minutes, not 30 s.
		expect(
			decideFailure({
				...send,
				failure: { kind: "retryable", minDelayMs: 600_000 },
			}),
		).toEqual({
			outcome: "retry",
			delayMs: 600_000,
			retryAt: "2026-11-16T10:10:00.000Z",
			retryDeadlineAt: "2026-11-17T10:00:00.000Z",
		});
		// The exponential backoff wins once it is longer than the hint.
		expect(
			decideFailure({
				...send,
				attemptCount: 7,
				failure: { kind: "retryable", minDelayMs: 600_000 },
			}),
		).toMatchObject({ outcome: "retry", delayMs: 1_800_000 });
		// Still bounded by the retry deadline.
		expect(
			decideFailure({
				...send,
				retryDeadlineAt: "2026-11-16T10:05:00.000Z",
				failure: { kind: "retryable", minDelayMs: 600_000 },
			}),
		).toEqual({ outcome: "dead_letter", reason: "retry_deadline" });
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
