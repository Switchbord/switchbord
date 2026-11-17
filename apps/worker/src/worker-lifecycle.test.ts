import { parseWorkerEnv } from "@repo/domain";
import type { Logger } from "@repo/observability";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	createFakeLeaseStore,
	type FakeLeaseStore,
} from "./__tests__/fake-lease-store";

/**
 * BORD-1089 worker lifecycle: drain loop, idle backoff, graceful shutdown,
 * fenced leases + heartbeat, retry/dead-letter policy and lifecycle logs.
 * The @repo/database lease RPCs are replaced by an in-memory store that
 * applies the same fencing rules as the SQL functions.
 */

const store = vi.hoisted(() => ({ current: undefined as unknown }));
const fake = () => store.current as FakeLeaseStore;
const mockExecuteOutboxJob = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	claimNextOutboxJobLease: async (input: never) => fake().claim(input),
	claimNextRealtimeOutboxJobLease: async (input: never) => fake().claim(input),
	completeOutboxJobLease: async (input: never) => fake().complete(input),
	failOutboxJobLease: async (input: never) => fake().fail(input),
	heartbeatOutboxJobLease: async (input: never) => fake().heartbeat(input),
	executeOutboxJob: mockExecuteOutboxJob,
	createAdminClient: () => ({}),
	getOutboxBacklogSnapshot: async () => ({
		observedAt: new Date().toISOString(),
		nextDuePending: null,
		pendingCount: 0,
	}),
}));
vi.mock("./campaign-responder-runtime", () => ({
	parseCampaignResponderDraftJobPayload: vi.fn(),
	runCampaignResponderDraftJob: vi.fn(),
}));
vi.mock("./connector-draft-run-runtime", () => ({
	parseConnectorDraftRunJobPayload: vi.fn(),
	runConnectorDraftRunJob: vi.fn(),
}));
vi.mock("./proactive-draft-runtime", () => ({ runProactiveDraftJob: vi.fn() }));
vi.mock("./response-ai-runtime", () => ({
	parseResponseAiAgentJobPayload: vi.fn(),
	runResponseAiAgentJob: vi.fn(),
}));

const silentLogger = (): Logger => ({
	debug: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
});

const ok = { jobType: "template.sync", summary: "ok" };

const baseEnv = (overrides: Record<string, string> = {}) => ({
	NODE_ENV: "test",
	WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "3600000",
	WORKER_POLL_INTERVAL_MS: "1000",
	...overrides,
});

const runtimeConfig = async (overrides: Record<string, unknown> = {}) => {
	const { parseWorkerRuntimeConfig } = await import("./worker-config");
	return { ...parseWorkerRuntimeConfig({}), ...overrides };
};

const rateLimitError = () =>
	Object.assign(new Error("Meta rate limit (131056): pair rate limit hit"), {
		metaRateLimitCode: 131056,
	});

beforeEach(() => {
	store.current = createFakeLeaseStore();
	mockExecuteOutboxJob.mockReset();
	mockExecuteOutboxJob.mockResolvedValue(ok);
});

afterEach(() => {
	vi.useRealTimers();
	vi.resetModules();
});

describe("drain loop", () => {
	test("drains 1,000 no-op jobs at concurrency 4 in well under 10% of the sleep-per-job time (main: >=250 s)", async () => {
		for (let i = 0; i < 1000; i++) fake().enqueue();
		const { startWorker } = await import("./worker");
		const startedAt = Date.now();
		const worker = startWorker(baseEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }), {
			logger: silentLogger(),
		});

		await vi.waitFor(() => expect(fake().count("completed")).toBe(1000), {
			timeout: 25_000,
			interval: 20,
		});
		const elapsedMs = Date.now() - startedAt;
		await worker.shutdown(1_000);

		expect(elapsedMs).toBeLessThan(25_000);
		expect(fake().jobs.every((job) => job.completions === 1)).toBe(true);
	}, 30_000);

	test("an idle worker polls about once per WORKER_IDLE_BACKOFF_MAX_MS per lane, independent of concurrency", async () => {
		vi.useFakeTimers();
		const { startWorker } = await import("./worker");
		const worker = startWorker(baseEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }), {
			logger: silentLogger(),
		});

		await vi.advanceTimersByTimeAsync(600_000);
		const claims = fake().claimCalls;
		const done = worker.shutdown(1_000);
		await vi.advanceTimersByTimeAsync(1_000);
		await done;

		// Default cap 2 s → ~0.5 claims/s for the single idle poller. Four loops
		// polling on their own would be ~2/s.
		expect(claims).toBeGreaterThan(0);
		expect(claims / 600).toBeLessThanOrEqual(0.55);
	});

	test("new work wakes the parked loops so a burst drains in parallel", async () => {
		vi.useFakeTimers();
		mockExecuteOutboxJob.mockImplementation(
			() => new Promise((resolve) => setTimeout(() => resolve(ok), 1_000)),
		);
		const { startWorker } = await import("./worker");
		const worker = startWorker(baseEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }), {
			logger: silentLogger(),
		});
		await vi.advanceTimersByTimeAsync(60_000);

		for (let i = 0; i < 8; i++) fake().enqueue();
		// Step until the idle poller picks the first job up (<= 12 s backoff).
		let firstClaim: { readonly at: number } | undefined;
		for (let step = 0; step < 140 && !firstClaim; step++) {
			await vi.advanceTimersByTimeAsync(100);
			firstClaim = fake().claimLog.find((entry) => entry.jobId !== null);
		}
		expect(firstClaim).toBeDefined();
		// 8 x 1 s jobs on 4 loops: ~2 s in parallel, 8 s on a single poller.
		await vi.advanceTimersByTimeAsync(2_500);
		expect(fake().count("completed")).toBe(8);

		const done = worker.shutdown(1_000);
		await vi.advanceTimersByTimeAsync(1_000);
		await done;
	});

	test("health ticks on claim round-trips only, not on claim errors", async () => {
		vi.useFakeTimers();
		const onTick = vi.fn();
		store.current = {
			...createFakeLeaseStore(),
			claim: () => {
				throw new Error(
					"Could not find the function public.claim_next_outbox_job_leased",
				);
			},
		};
		const { startWorker } = await import("./worker");
		const broken = startWorker(baseEnv({ WORKER_DISPATCH_CONCURRENCY: "2" }), {
			logger: silentLogger(),
			onTick,
		});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(onTick).not.toHaveBeenCalled();
		let done = broken.shutdown(1_000);
		await vi.advanceTimersByTimeAsync(1_000);
		await done;

		store.current = createFakeLeaseStore();
		const healthy = startWorker(baseEnv({ WORKER_DISPATCH_CONCURRENCY: "2" }), {
			logger: silentLogger(),
			onTick,
		});
		await vi.advanceTimersByTimeAsync(5_000);
		expect(onTick).toHaveBeenCalled();
		done = healthy.shutdown(1_000);
		await vi.advanceTimersByTimeAsync(1_000);
		await done;
	});

	test("WORKER_DRAIN_ENABLED=false restores the legacy sleep after every cycle", async () => {
		vi.useFakeTimers();
		for (let i = 0; i < 10; i++) fake().enqueue();
		const { startWorker } = await import("./worker");
		const worker = startWorker(
			baseEnv({
				WORKER_DISPATCH_CONCURRENCY: "1",
				WORKER_DRAIN_ENABLED: "false",
			}),
			{ logger: silentLogger() },
		);

		await vi.advanceTimersByTimeAsync(5_500);
		expect(fake().count("completed")).toBe(5);
		const done = worker.shutdown(1_000);
		await vi.advanceTimersByTimeAsync(1_000);
		await done;
	});
});

describe("graceful shutdown", () => {
	test("SIGTERM during 20 in-flight jobs: stops claiming, completes all 20 once, loses nothing", async () => {
		for (let i = 0; i < 50; i++) fake().enqueue();
		mockExecuteOutboxJob.mockImplementation(
			() => new Promise((resolve) => setTimeout(() => resolve(ok), 200)),
		);
		const { startWorker } = await import("./worker");
		const worker = startWorker(baseEnv({ WORKER_DISPATCH_CONCURRENCY: "20" }), {
			logger: silentLogger(),
		});
		await vi.waitFor(() => expect(fake().count("running")).toBe(20), {
			timeout: 5_000,
			interval: 5,
		});
		const inFlightIds = fake()
			.jobs.filter((job) => job.status === "running")
			.map((job) => job.id);
		const claimsAtSignal = fake().claimCalls;
		const completedAtSignal = fake().count("completed");
		const pendingAtSignal = fake().count("pending");

		const result = await worker.shutdown(5_000);

		expect(result).toEqual({ drained: true, inFlight: 0 });
		expect(fake().claimCalls).toBe(claimsAtSignal);
		for (const id of inFlightIds) {
			expect(fake().byId(id)).toMatchObject({
				status: "completed",
				completions: 1,
			});
		}
		expect(fake().count("completed")).toBe(completedAtSignal + 20);
		expect(pendingAtSignal).toBeGreaterThan(0);
		expect(fake().count("pending")).toBe(pendingAtSignal);
		expect(fake().count("running")).toBe(0);
		expect(fake().jobs.every((job) => job.completions <= 1)).toBe(true);
		expect(
			fake()
				.jobs.filter((job) => job.status === "pending")
				.every((job) => job.attemptCount === 0),
		).toBe(true);
	}, 15_000);

	test("jobs still running at the deadline are left for lease expiry and never double-completed", async () => {
		const [first, second] = [fake().enqueue(), fake().enqueue()];
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		mockExecuteOutboxJob.mockImplementation(async () => {
			await gate;
			return ok;
		});
		const { startWorker } = await import("./worker");
		const worker = startWorker(baseEnv({ WORKER_DISPATCH_CONCURRENCY: "2" }), {
			logger: silentLogger(),
			config: await runtimeConfig({ leaseHeartbeatMs: 20 }),
		});
		await vi.waitFor(() => expect(fake().count("running")).toBe(2), {
			timeout: 5_000,
			interval: 5,
		});
		const tokenA = fake().byId(first.id).leaseToken;

		const result = await worker.shutdown(100);

		expect(result).toEqual({ drained: false, inFlight: 2 });
		// Not released: the rows keep worker A's lease until it expires.
		expect(fake().byId(first.id)).toMatchObject({
			status: "running",
			leaseToken: tokenA,
		});
		const heartbeatsAtDeadline = fake().heartbeatCalls;

		// Lease expires; worker B re-claims and completes the first job.
		const tokenB = fake().expireAndReclaim(first.id);
		expect(fake().complete({ jobId: first.id, leaseToken: tokenB })).not.toBe(
			null,
		);
		release();
		await vi.waitFor(() =>
			expect(fake().byId(second.id).status).toBe("completed"),
		);
		await new Promise((resolve) => setTimeout(resolve, 100));

		expect(fake().byId(first.id).completions).toBe(1);
		expect(fake().byId(second.id).completions).toBe(1);
		expect(fake().heartbeatCalls).toBe(heartbeatsAtDeadline);
	}, 15_000);
});

describe("fenced leases", () => {
	test("after another worker re-claims an expired lease, this worker's complete updates nothing", async () => {
		const job = fake().enqueue({ jobType: "template.sync" });
		mockExecuteOutboxJob.mockImplementation(async () => {
			fake().expireAndReclaim(job.id);
			return ok;
		});
		const logger = silentLogger();
		const { runWorkerCycle } = await import("./worker");

		const outcome = await runWorkerCycle(
			undefined,
			logger,
			parseWorkerEnv(baseEnv()),
			{
				config: await runtimeConfig(),
			},
		);

		expect(outcome).toBe("processed");
		expect(fake().byId(job.id)).toMatchObject({
			status: "running",
			completions: 0,
		});
		expect(fake().fencedWrites).toBe(1);
		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job completion skipped because job was no longer running",
			expect.objectContaining({
				event: "outbox.job.lease_lost",
				jobId: job.id,
				jobType: "template.sync",
				workspaceId: "workspace-1",
			}),
		);
		expect(logger.info).not.toHaveBeenCalledWith(
			"Completed outbox job execution",
			expect.anything(),
		);
	});

	test("a failure after losing the lease is not written back", async () => {
		const job = fake().enqueue();
		mockExecuteOutboxJob.mockImplementation(async () => {
			fake().expireAndReclaim(job.id);
			throw new Error("provider unavailable");
		});
		const logger = silentLogger();
		const { runWorkerCycle } = await import("./worker");

		await runWorkerCycle(undefined, logger, parseWorkerEnv(baseEnv()), {
			config: await runtimeConfig(),
		});

		expect(fake().byId(job.id)).toMatchObject({
			status: "running",
			lastError: null,
		});
		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job failure update skipped because the lease was lost",
			expect.objectContaining({
				event: "outbox.job.lease_lost",
				jobId: job.id,
			}),
		);
	});

	test("heartbeats extend the lease while a long job runs and report a lost lease", async () => {
		vi.useFakeTimers();
		// audio.transcribe runs through executeOutboxJob (the mocked handler).
		const long = fake().enqueue({ jobType: "audio.transcribe" });
		mockExecuteOutboxJob.mockImplementation(
			() => new Promise((resolve) => setTimeout(() => resolve(ok), 35_000)),
		);
		const logger = silentLogger();
		const onTick = vi.fn();
		const { runWorkerCycle } = await import("./worker");
		const config = await runtimeConfig({
			leaseMs: 30_000,
			leaseHeartbeatMs: 10_000,
		});

		const cycle = runWorkerCycle(undefined, logger, parseWorkerEnv(baseEnv()), {
			config,
			onTick,
		});
		await vi.advanceTimersByTimeAsync(35_000);
		await cycle;

		expect(fake().heartbeatCalls).toBe(3);
		expect(onTick).toHaveBeenCalledTimes(3);
		expect(fake().byId(long.id)).toMatchObject({
			status: "completed",
			completions: 1,
		});

		const lost = fake().enqueue({ jobType: "audio.transcribe" });
		const second = runWorkerCycle(
			undefined,
			logger,
			parseWorkerEnv(baseEnv()),
			{
				config,
			},
		);
		await vi.advanceTimersByTimeAsync(15_000);
		fake().expireAndReclaim(lost.id);
		await vi.advanceTimersByTimeAsync(20_000);
		await second;

		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job lease heartbeat failed",
			expect.objectContaining({
				event: "outbox.job.heartbeat_failed",
				reason: "lease_lost",
				jobId: lost.id,
				jobType: "audio.transcribe",
				workspaceId: "workspace-1",
			}),
		);
		// No further heartbeats after the loss (3 for the first job, 2 for this one).
		expect(fake().heartbeatCalls).toBe(5);
	});
});

describe("retry and dead-letter policy", () => {
	test("a rate-limited job re-claimed 20 times is not dead-lettered by attempt count", async () => {
		store.current = createFakeLeaseStore({ ignoreSchedule: true });
		const job = fake().enqueue({ jobType: "message.dispatch", maxAttempts: 3 });
		mockExecuteOutboxJob.mockRejectedValue(rateLimitError());
		const { runWorkerCycle } = await import("./worker");
		const config = await runtimeConfig({ maxRateLimitRetries: 20 });
		const logger = silentLogger();

		for (let i = 0; i < 20; i++) {
			await runWorkerCycle(undefined, logger, parseWorkerEnv(baseEnv()), {
				config,
			});
		}
		expect(fake().byId(job.id)).toMatchObject({
			status: "rate_limited",
			attemptCount: 0,
			rateLimitCount: 20,
		});

		// The rate-limit budget itself is bounded: the 21st bounce dead-letters.
		await runWorkerCycle(undefined, logger, parseWorkerEnv(baseEnv()), {
			config,
		});
		expect(fake().byId(job.id)).toMatchObject({
			status: "dead_letter",
			lastError: expect.stringContaining("Meta rate limit (131056)"),
		});
		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job dead-lettered",
			expect.objectContaining({
				event: "outbox.job.dead_lettered",
				reason: "rate_limit_cap",
				jobType: "message.dispatch",
			}),
		);
	});

	test("a job past max attempts lands in dead-letter with its last error", async () => {
		const job = fake().enqueue({ attemptCount: 2, maxAttempts: 3 });
		mockExecuteOutboxJob.mockRejectedValue(new Error("provider unavailable"));
		const { runWorkerCycle } = await import("./worker");
		const logger = silentLogger();

		await runWorkerCycle(undefined, logger, parseWorkerEnv(baseEnv()), {
			config: await runtimeConfig(),
		});

		expect(fake().byId(job.id)).toMatchObject({
			status: "dead_letter",
			attemptCount: 3,
			lastError: "provider unavailable",
		});
		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job dead-lettered",
			expect.objectContaining({ reason: "max_attempts", attemptCount: 3 }),
		);
	});

	test("a retryable failure is re-queued with backoff and a retry deadline", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-16T10:00:00.000Z"));
		const job = fake().enqueue({ jobType: "message.dispatch" });
		mockExecuteOutboxJob.mockRejectedValue(new Error("provider unavailable"));
		const { runWorkerCycle } = await import("./worker");

		await runWorkerCycle(undefined, silentLogger(), parseWorkerEnv(baseEnv()), {
			config: await runtimeConfig(),
		});

		expect(fake().byId(job.id)).toMatchObject({
			status: "pending",
			attemptCount: 1,
			lastError: "provider unavailable",
			scheduledAt: "2026-11-16T10:00:30.000Z",
			// customer-visible sends get the 24 h send deadline
			retryDeadlineAt: "2026-11-17T10:00:00.000Z",
		});
	});

	test("a job whose next retry would land past its deadline is dead-lettered", async () => {
		const job = fake().enqueue({
			retryDeadlineAt: new Date(Date.now() + 10_000).toISOString(),
		});
		mockExecuteOutboxJob.mockRejectedValue(new Error("still failing"));
		const { runWorkerCycle } = await import("./worker");
		const logger = silentLogger();

		await runWorkerCycle(undefined, logger, parseWorkerEnv(baseEnv()), {
			config: await runtimeConfig(),
		});

		expect(fake().byId(job.id)).toMatchObject({
			status: "dead_letter",
			lastError: "still failing",
		});
		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job dead-lettered",
			expect.objectContaining({ reason: "retry_deadline" }),
		);
	});

	test("an unknown job type dead-letters on its first claim", async () => {
		const job = fake().enqueue({ jobType: "integration.emarsys.custom_event" });
		mockExecuteOutboxJob.mockRejectedValue(
			new Error(
				"unsupported outbox job type: integration.emarsys.custom_event",
			),
		);
		const { runWorkerCycle } = await import("./worker");

		await runWorkerCycle(undefined, silentLogger(), parseWorkerEnv(baseEnv()), {
			config: await runtimeConfig(),
		});

		expect(fake().byId(job.id)).toMatchObject({
			status: "dead_letter",
			attemptCount: 1,
			lastError:
				"unsupported outbox job type: integration.emarsys.custom_event",
		});
	});
});

describe("stale send valve (WORKER_MAX_SEND_JOB_AGE_MS)", () => {
	const hoursAgo = (hours: number) =>
		new Date(Date.now() - hours * 3_600_000).toISOString();

	test("disabled by default: an old send still runs", async () => {
		const job = fake().enqueue({
			jobType: "message.dispatch",
			createdAt: hoursAgo(48),
			scheduledAt: hoursAgo(48),
		});
		const { runWorkerCycle } = await import("./worker");

		await runWorkerCycle(undefined, silentLogger(), parseWorkerEnv(baseEnv()), {
			config: await runtimeConfig(),
		});

		expect(mockExecuteOutboxJob).toHaveBeenCalledTimes(1);
		expect(fake().byId(job.id).status).toBe("completed");
	});

	test("when set, sends and campaign dispatches older than the limit are dead-lettered without running", async () => {
		const config = await runtimeConfig({ maxSendJobAgeMs: 3_600_000 });
		const stale = [
			fake().enqueue({
				jobType: "message.dispatch",
				createdAt: hoursAgo(2),
				scheduledAt: hoursAgo(2),
			}),
			fake().enqueue({
				jobType: "message.reaction.dispatch",
				createdAt: hoursAgo(3),
				scheduledAt: hoursAgo(3),
			}),
			fake().enqueue({
				jobType: "campaign.dispatch",
				createdAt: hoursAgo(5),
				scheduledAt: hoursAgo(5),
			}),
		];
		const logger = silentLogger();
		const { runWorkerCycle } = await import("./worker");

		for (let i = 0; i < stale.length; i++) {
			await runWorkerCycle(undefined, logger, parseWorkerEnv(baseEnv()), {
				config,
			});
		}

		expect(mockExecuteOutboxJob).not.toHaveBeenCalled();
		for (const job of stale) {
			expect(fake().byId(job.id)).toMatchObject({
				status: "dead_letter",
				attemptCount: 1,
				lastError: expect.stringContaining("stale_at_claim"),
			});
		}
		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job dead-lettered",
			expect.objectContaining({
				event: "outbox.job.dead_lettered",
				reason: "stale_at_claim",
				jobType: "campaign.dispatch",
				workspaceId: "workspace-1",
			}),
		);
	});

	test("fresh sends, long-scheduled sends that just became due, and non-send jobs still run", async () => {
		const config = await runtimeConfig({ maxSendJobAgeMs: 3_600_000 });
		const runnable = [
			fake().enqueue({
				jobType: "message.dispatch",
				createdAt: hoursAgo(0.1),
				scheduledAt: hoursAgo(0.1),
			}),
			// created three days ago, due 12 minutes ago: measured from when due
			fake().enqueue({
				jobType: "message.dispatch",
				createdAt: hoursAgo(72),
				scheduledAt: hoursAgo(0.2),
			}),
			fake().enqueue({
				jobType: "process_webhook_event",
				createdAt: hoursAgo(72),
				scheduledAt: hoursAgo(72),
			}),
		];
		const { runWorkerCycle } = await import("./worker");

		for (let i = 0; i < runnable.length; i++) {
			await runWorkerCycle(
				undefined,
				silentLogger(),
				parseWorkerEnv(baseEnv()),
				{
					config,
				},
			);
		}

		expect(mockExecuteOutboxJob).toHaveBeenCalledTimes(3);
		for (const job of runnable) {
			expect(fake().byId(job.id).status).toBe("completed");
		}
	});
});

describe("lifecycle logs", () => {
	test("claim, start, complete, fail and dead-letter carry jobType and workspaceId but no payload", async () => {
		const sentinel = "PAYLOAD-SENTINEL-6f1c";
		fake().enqueue({
			jobType: "message.dispatch",
			workspaceId: "workspace-logs",
			payload: { body: sentinel },
		});
		fake().enqueue({
			jobType: "message.dispatch",
			workspaceId: "workspace-logs",
			payload: { body: sentinel },
			attemptCount: 9,
			maxAttempts: 10,
		});
		mockExecuteOutboxJob
			.mockResolvedValueOnce(ok)
			.mockRejectedValueOnce(new Error("provider unavailable"));
		const logger = silentLogger();
		const { runWorkerCycle } = await import("./worker");
		const env = parseWorkerEnv(baseEnv());
		const config = await runtimeConfig();

		await runWorkerCycle(undefined, logger, env, { config });
		await runWorkerCycle(undefined, logger, env, { config });

		const calls = [
			...vi.mocked(logger.info).mock.calls,
			...vi.mocked(logger.warn).mock.calls,
			...vi.mocked(logger.error).mock.calls,
		];
		const events = new Map(
			calls.map(([message, payload]) => [
				(payload as Record<string, unknown> | undefined)?.event,
				{ message, payload: payload as Record<string, unknown> },
			]),
		);
		for (const event of [
			"outbox.job.claimed",
			"outbox.job.started",
			"outbox.job.completed",
			"outbox.job.failed",
			"outbox.job.dead_lettered",
		]) {
			expect(events.get(event)?.payload).toMatchObject({
				jobType: "message.dispatch",
				workspaceId: "workspace-logs",
			});
		}
		expect(JSON.stringify(calls)).not.toContain(sentinel);
	});
});
