import { parseWorkerEnv } from "@repo/domain";
import type { Logger } from "@repo/observability";
import type { DoorbellLane } from "@repo/queue";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	createFakeDoorbellQueues,
	DOORBELL_TEMPLATE,
	FAKE_TIMERS,
	type FakeDoorbellQueues,
	runUntil,
	runUntilSettled,
} from "./__tests__/fake-doorbell-queues";
import {
	createFakeLeaseStore,
	type FakeJob,
	type FakeLeaseStore,
} from "./__tests__/fake-lease-store";
import { createWorkerHealth } from "./health";

/**
 * BORD-1091 (ADR Q §3.3, §8 Q2): WORKER_DISPATCH=sqs end to end on the worker
 * loops — parked loops, doorbell wake-ups by lane, the lost-wake race, the
 * startup sweep, shutdown and health while idle. Poll mode is covered by the
 * unchanged worker.test.ts / worker-lifecycle.test.ts suites.
 */

const state = vi.hoisted(() => ({
	store: undefined as unknown,
	pickers: [] as Array<{
		readonly picker: "realtime" | "general";
		readonly include?: readonly string[];
		readonly at: number;
	}>,
	claimDelayMs: 0,
	claimError: null as Error | null,
	probeError: null as Error | null,
	probes: 0,
}));
const fake = () => state.store as FakeLeaseStore;
const mockExecuteOutboxJob = vi.hoisted(() => vi.fn());
const REALTIME_TYPES = ["message.dispatch"];

const delayed = async <T>(value: T): Promise<T> => {
	if (state.claimDelayMs > 0) {
		await new Promise((resolve) => setTimeout(resolve, state.claimDelayMs));
	}
	return value;
};

vi.mock("@repo/database", () => ({
	claimNextOutboxJobLease: async (input: {
		readonly includeJobTypes?: readonly string[];
		readonly leaseSeconds: number;
	}) => {
		state.pickers.push({
			picker: "general",
			include: input.includeJobTypes,
			at: Date.now(),
		});
		if (state.claimError) throw state.claimError;
		// Decided now, answered later: a claim that saw the table before a
		// concurrent commit.
		return delayed(fake().claim(input));
	},
	claimNextRealtimeOutboxJobLease: async (input: {
		readonly leaseSeconds: number;
	}) => {
		state.pickers.push({ picker: "realtime", at: Date.now() });
		if (state.claimError) throw state.claimError;
		return delayed(fake().claim({ ...input, includeJobTypes: REALTIME_TYPES }));
	},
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
	getNextOutboxDueAt: async () => {
		state.probes += 1;
		if (state.probeError) throw state.probeError;
		const due = fake()
			.jobs.filter((job) => job.status === "pending")
			.map((job) => Date.parse(job.scheduledAt));
		return due.length > 0 ? new Date(Math.min(...due)).toISOString() : null;
	},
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

const START = Date.parse("2026-11-18T10:00:00.000Z");
const WORKSPACE_ID = "6f0c3a52-8d1e-4b7a-9c2f-1e5d7a9b3c40";
const durations = new Map<string, number>();

const silentLogger = (): Logger => ({
	debug: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
});

const sqsEnv = (overrides: Record<string, string> = {}) => ({
	NODE_ENV: "test",
	WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "3600000",
	WORKER_DISPATCH: "sqs",
	OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: DOORBELL_TEMPLATE,
	...overrides,
});

const start = async (
	env: Record<string, string>,
	options: { readonly onTick?: () => void; readonly logger?: Logger } = {},
) => {
	const sqs = createFakeDoorbellQueues();
	const createDoorbellTransport = vi.fn(() => sqs.transport);
	const { startWorker } = await import("./worker");
	const handle = startWorker(env, {
		logger: options.logger ?? silentLogger(),
		onTick: options.onTick,
		createDoorbellTransport,
	});
	await runUntil(Date.now() + 1);
	return { handle, sqs, createDoorbellTransport };
};

const enqueue = (
	sqs: FakeDoorbellQueues | null,
	input: {
		readonly jobType?: string;
		readonly lane?: DoorbellLane;
		readonly durationMs?: number;
	} = {},
): FakeJob => {
	const job = fake().enqueue({
		jobType: input.jobType ?? "template.sync",
		workspaceId: WORKSPACE_ID,
	});
	durations.set(job.id, input.durationMs ?? 50);
	if (sqs) {
		sqs.ring({
			id: job.id,
			jobType: job.jobType,
			workspaceId: job.workspaceId,
			createdAt: job.createdAt,
			lane: input.lane ?? "bulk",
		});
	}
	return job;
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: [...FAKE_TIMERS], now: START });
	state.store = createFakeLeaseStore();
	state.pickers = [];
	state.claimDelayMs = 0;
	state.claimError = null;
	state.probeError = null;
	state.probes = 0;
	durations.clear();
	mockExecuteOutboxJob.mockReset();
	mockExecuteOutboxJob.mockImplementation(async (jobId: string) => {
		await new Promise((resolve) =>
			setTimeout(resolve, durations.get(jobId) ?? 50),
		);
		return { jobType: "test", summary: "ok" };
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.resetModules();
});

describe("WORKER_DISPATCH=sqs", () => {
	test("poll (default) builds no SQS transport and never probes", async () => {
		const { handle, createDoorbellTransport } = await start({
			NODE_ENV: "test",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "3600000",
			OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: DOORBELL_TEMPLATE,
		});
		await runUntil(START + 600_000);
		expect(handle.dispatch).toBe("poll");
		expect(createDoorbellTransport).not.toHaveBeenCalled();
		expect(state.probes).toBe(0);
		expect(fake().claimCalls).toBeGreaterThan(250);
		await runUntilSettled(handle.shutdown(1_000));
	});

	test("loops start parked; the startup sweep drains what was already due, then 0 claims while idle", async () => {
		for (let i = 0; i < 3; i++) enqueue(null);
		const { handle } = await start(sqsEnv());
		await runUntil(START + 5_000);
		expect(fake().count("completed")).toBe(3);
		const claimsAfterDrain = fake().claimCalls;
		expect(claimsAfterDrain).toBe(4); // 3 jobs + the empty claim that parks
		await runUntil(START + 3_600_000);
		expect(fake().claimCalls).toBe(claimsAfterDrain);
		expect(state.probes).toBe(61);
		await runUntilSettled(handle.shutdown(1_000));
	});

	test("one doorbell wakes one of four parked loops; its successful claim brings in one more (3 claims)", async () => {
		const { handle, sqs } = await start(
			sqsEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }),
		);
		enqueue(sqs);
		await runUntil(START + 59_000);
		expect(fake().count("completed")).toBe(1);
		// The claim that got the job, the chain-woken loop's empty claim, and
		// the first loop's empty claim after the job.
		expect(fake().claimLog.map((entry) => entry.jobId !== null)).toEqual([
			true,
			false,
			false,
		]);
		await runUntilSettled(handle.shutdown(1_000));
	});

	test("review B1: one doorbell standing for a burst (Q1 merges rings per lane) drains at full concurrency: c4, 8 x 30 s jobs, last start ~31 s", async () => {
		const { handle, sqs } = await start(
			sqsEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }),
		);
		await runUntil(START + 1_000);
		const jobs = Array.from({ length: 8 }, () =>
			enqueue(null, { durationMs: 30_000 }),
		);
		const head = jobs[0] as FakeJob;
		// One SQS message for the whole group, carrying only the head's id.
		sqs.ring({
			id: head.id,
			jobType: head.jobType,
			workspaceId: head.workspaceId,
			createdAt: head.createdAt,
			lane: "bulk",
		});
		await runUntil(START + 1_100);
		expect(fake().count("running")).toBe(4);
		await runUntil(START + 40_000);
		const starts = jobs.map(
			(job) => Date.parse(fake().byId(job.id).startedAt ?? "") - START,
		);
		expect(Math.max(...starts)).toBeGreaterThanOrEqual(31_000);
		expect(Math.max(...starts)).toBeLessThanOrEqual(31_500);
		await runUntilSettled(handle.shutdown(40_000));
	});

	test("review B1: a doorbell whose head job already runs here still wakes a parked loop (the id stands for its group)", async () => {
		const { handle, sqs } = await start(
			sqsEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }),
		);
		const head = enqueue(sqs, { durationMs: 30_000 });
		await runUntil(START + 1_000);
		expect(fake().byId(head.id).status).toBe("running");
		const rest = [enqueue(null), enqueue(null)];
		sqs.ring({
			id: head.id,
			jobType: head.jobType,
			workspaceId: head.workspaceId,
			createdAt: head.createdAt,
			lane: "bulk",
		});
		await runUntil(START + 1_200);
		for (const job of rest) {
			expect(fake().byId(job.id).status).toBe("completed");
		}
		await runUntilSettled(handle.shutdown(40_000));
	});

	test("review N1: claims failing for longer than the staleness window turn /healthz stale while receives and probes succeed; recovery clears it", async () => {
		const health = createWorkerHealth({ staleMs: 120_000 });
		const { handle, sqs } = await start(sqsEnv(), { onTick: health.tick });
		state.claimError = new Error(
			"Could not find the function public.claim_next_outbox_job_leased",
		);
		for (let t = 10_000; t <= 600_000; t += 10_000) {
			enqueue(sqs);
			await runUntil(START + t);
		}
		expect(fake().count("completed")).toBe(0);
		expect(state.probes).toBeGreaterThan(5);
		expect(health.snapshot().status).toBe("stale");
		state.claimError = null;
		// Error backoff is at most 30 s + 20 % jitter.
		await runUntil(Date.now() + 50_000);
		expect(health.snapshot().status).toBe("ok");
		expect(fake().count("completed")).toBe(60);
		await runUntilSettled(handle.shutdown(1_000));
	}, 30_000);

	test("review N5: a one-time startup warning when the worker's own doorbell publisher is off", async () => {
		const events = async (env: Record<string, string>) => {
			const logger = silentLogger();
			const { handle } = await start(env, { logger });
			await runUntilSettled(handle.shutdown(1_000));
			vi.resetModules();
			return vi
				.mocked(logger.warn)
				.mock.calls.filter(
					([, payload]) =>
						(payload as Record<string, unknown> | undefined)?.event ===
						"outbox.doorbell.publisher_off",
				);
		};
		const off = await events(sqsEnv());
		expect(off).toHaveLength(1);
		expect(off[0]?.[1]).toMatchObject({
			event: "outbox.doorbell.publisher_off",
			dispatch: "sqs",
		});
		expect(await events(sqsEnv({ OUTBOX_DOORBELL: "sqs" }))).toHaveLength(0);
		expect(
			await events({
				NODE_ENV: "test",
				WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "3600000",
			}),
		).toHaveLength(0);
	});

	test("four doorbells run four long jobs in parallel", async () => {
		const { handle, sqs } = await start(
			sqsEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }),
		);
		for (let i = 0; i < 4; i++) enqueue(sqs, { durationMs: 5_000 });
		await runUntil(START + 1_000);
		expect(fake().count("running")).toBe(4);
		await runUntil(START + 6_500);
		expect(fake().count("completed")).toBe(4);
		await runUntilSettled(handle.shutdown(1_000));
	});

	test("a backlog found by the sweep ramps up to full concurrency", async () => {
		for (let i = 0; i < 12; i++) enqueue(null, { durationMs: 1_000 });
		const { handle } = await start(
			sqsEnv({ WORKER_DISPATCH_CONCURRENCY: "4" }),
		);
		let peak = 0;
		for (let t = 0; t < 6_000; t += 100) {
			await runUntil(START + t);
			peak = Math.max(peak, fake().count("running"));
		}
		expect(peak).toBe(4);
		await runUntil(START + 10_000);
		expect(fake().count("completed")).toBe(12);
		await runUntilSettled(handle.shutdown(1_000));
	});

	test("doorbells wake the loops able to claim their lane: realtime -> realtime lane, ai -> slow lane, bulk -> general; busy realtime falls back to general", async () => {
		const { handle, sqs } = await start(
			sqsEnv({
				WORKER_DISPATCH_CONCURRENCY: "3",
				WORKER_FAST_LANE_RESERVED: "1",
				WORKER_SLOW_LANE_RESERVED: "1",
			}),
		);
		enqueue(sqs, { jobType: "message.dispatch", lane: "realtime" });
		await runUntil(START + 1_000);
		expect(state.pickers.map((call) => call.picker)).toEqual([
			"realtime",
			"realtime",
		]);

		state.pickers = [];
		enqueue(sqs, { jobType: "audio.transcribe", lane: "ai" });
		await runUntil(START + 2_000);
		expect(state.pickers[0]?.picker).toBe("general");
		expect(state.pickers[0]?.include).toContain("audio.transcribe");

		state.pickers = [];
		enqueue(sqs, { jobType: "template.sync", lane: "bulk" });
		await runUntil(START + 3_000);
		expect(state.pickers[0]).toMatchObject({ picker: "general" });
		expect(state.pickers[0]?.include).toBeUndefined();

		// The realtime loop is busy for 10 s: the next realtime doorbell goes to
		// the general loop, which can claim realtime work too.
		enqueue(sqs, {
			jobType: "message.dispatch",
			lane: "realtime",
			durationMs: 10_000,
		});
		await runUntil(START + 4_000);
		expect(fake().count("running")).toBe(1);
		state.pickers = [];
		const second = enqueue(sqs, {
			jobType: "message.dispatch",
			lane: "realtime",
		});
		await runUntil(START + 5_000);
		expect(fake().byId(second.id).status).toBe("completed");
		expect(state.pickers[0]).toMatchObject({ picker: "general" });
		expect(state.pickers[0]?.include).toBeUndefined();
		await runUntilSettled(handle.shutdown(15_000));
	});

	test("lost-wake race: a doorbell during an empty claim makes the loop claim again at once", async () => {
		const { handle, sqs } = await start(sqsEnv());
		state.claimDelayMs = 100;
		// Wake the parked loop; its claim sees an empty table and answers
		// 100 ms later.
		handle.wake("bulk");
		await runUntil(START + 50);
		expect(fake().claimCalls).toBe(1);
		// The job commits and its doorbell arrives while that claim is in flight.
		const job = enqueue(sqs);
		await runUntil(START + 400);
		expect(fake().byId(job.id).status).toBe("completed");
		expect(fake().claimLog.map((entry) => entry.jobId)).toEqual([
			null,
			job.id,
			null,
		]);
		await runUntilSettled(handle.shutdown(1_000));
	});

	test("shutdown aborts the long polls and the sweep before draining the in-flight job", async () => {
		const { handle, sqs } = await start(sqsEnv());
		const job = enqueue(sqs, { durationMs: 5_000 });
		await runUntil(START + 1_000);
		expect(fake().byId(job.id).status).toBe("running");
		const signals = sqs.receiveCalls.map((call) => call.signal);
		const receives = sqs.stats.receives;
		const probes = state.probes;
		const done = handle.shutdown(10_000);
		expect(signals.every((signal) => signal?.aborted)).toBe(true);
		const result = await runUntilSettled(done);
		expect(result).toEqual({ drained: true, inFlight: 0 });
		expect(fake().byId(job.id)).toMatchObject({
			status: "completed",
			completions: 1,
		});
		await runUntil(START + 300_000);
		expect(sqs.stats.receives).toBe(receives);
		expect(state.probes).toBe(probes);
		expect(sqs.inFlightReceives()).toBe(0);
	});

	test("health: an idle sqs worker never goes stale; SQS or the DB alone failing keeps it fresh; both failing turns it stale", async () => {
		const health = createWorkerHealth({ staleMs: 120_000 });
		const { handle, sqs } = await start(sqsEnv(), { onTick: health.tick });
		for (let t = 5_000; t <= 2 * 3_600_000; t += 5_000) {
			await runUntil(START + t);
			expect(health.snapshot().status, `idle at ${t} ms`).toBe("ok");
		}
		expect(fake().claimCalls).toBe(0);

		// Database down: receives still tick (<= 20 s).
		state.probeError = new Error("connect ECONNREFUSED");
		let t0 = Date.now();
		for (let t = 5_000; t <= 600_000; t += 5_000) {
			await runUntil(t0 + t);
			expect(health.snapshot().healthy).toBe(true);
		}
		// SQS down too: no receive, no probe ticks -> stale after 120 s.
		sqs.failReceivesWith(new Error("getaddrinfo ENOTFOUND"));
		t0 = Date.now();
		await runUntil(t0 + 150_000);
		expect(health.snapshot().status).toBe("stale");
		// SQS down alone: the 60 s probe keeps it fresh again.
		state.probeError = null;
		t0 = Date.now();
		await runUntil(t0 + 61_000);
		expect(health.snapshot().status).toBe("ok");
		for (let t = 5_000; t <= 600_000; t += 5_000) {
			await runUntil(t0 + 61_000 + t);
			expect(health.snapshot().healthy).toBe(true);
		}
		await runUntilSettled(handle.shutdown(1_000));
	}, 60_000);

	test("retry and rate-limit outcomes report their retry instant (the sqs one-shot timer); dead letters and lost leases do not", async () => {
		const { runWorkerCycle } = await import("./worker");
		const { parseWorkerRuntimeConfig } = await import("./worker-config");
		const config = parseWorkerRuntimeConfig({});
		const env = parseWorkerEnv({ NODE_ENV: "test" });
		const onRetryScheduled = vi.fn();
		const run = () =>
			runWorkerCycle(undefined, silentLogger(), env, {
				config,
				onRetryScheduled,
			});

		const retried = enqueue(null);
		mockExecuteOutboxJob.mockRejectedValueOnce(new Error("socket hang up"));
		await run();
		expect(onRetryScheduled).toHaveBeenLastCalledWith(
			fake().byId(retried.id).scheduledAt,
		);
		expect(Date.parse(fake().byId(retried.id).scheduledAt) - Date.now()).toBe(
			30_000,
		);
		fake().byId(retried.id).status = "cancelled";

		const limited = enqueue(null);
		mockExecuteOutboxJob.mockRejectedValueOnce(
			Object.assign(new Error("Meta rate limit"), {
				metaRateLimitCode: 131_049,
				retryAfterMs: 5_000,
			}),
		);
		await run();
		expect(onRetryScheduled).toHaveBeenLastCalledWith(
			fake().byId(limited.id).retryAt,
		);
		fake().byId(limited.id).status = "cancelled";
		expect(onRetryScheduled).toHaveBeenCalledTimes(2);

		enqueue(null);
		mockExecuteOutboxJob.mockRejectedValueOnce(
			Object.assign(new Error("payment"), { nonRetryable: true }),
		);
		await run();
		const lost = enqueue(null);
		mockExecuteOutboxJob.mockImplementationOnce(async () => {
			fake().expireAndReclaim(lost.id);
			throw new Error("socket hang up");
		});
		await run();
		expect(onRetryScheduled).toHaveBeenCalledTimes(2);
	});
});
