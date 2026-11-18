import type { Logger } from "@repo/observability";
import { doorbellLaneFor } from "@repo/queue";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	createFakeDoorbellQueues,
	DOORBELL_TEMPLATE,
	FAKE_TIMERS,
	runUntil,
	runUntilSettled,
} from "./fake-doorbell-queues";
import { createFakeLeaseStore, type FakeLeaseStore } from "./fake-lease-store";

/**
 * BORD-1091 (ADR Q §2 F1, §3.3, §8 Q2): claims per hour before/after the SQS
 * doorbell dispatch, measured on a deterministic 24 h simulation.
 *
 * - Fake timers + the in-memory lease store (same fencing rules as the SQL),
 *   counting every claim RPC (empty or not) and every next-due probe.
 * - A synthetic day inside the measured production range: no jobs between
 *   21:00 and 05:00 UTC, 2-51 jobs/h by day (485 jobs), enqueued at seeded
 *   random times. In `sqs` mode each job rings one doorbell 20-50 ms after its
 *   enqueue (post-commit send + long-poll delivery).
 * - Scenarios: poll at concurrency 1 (production today), poll at 4, sqs at 1
 *   and 4. The table goes into the PR next to F1 (729/h measured average,
 *   ≈ 1,740/h normalised to worker uptime).
 *
 * Time is stepped one timer at a time (`advanceTimersToNextTimer` plus one
 * real macrotask turn so promise chains settle), which keeps 24 h of 2 s
 * polling fast and exact.
 */

const state = vi.hoisted(() => ({
	store: undefined as unknown,
	probeLog: [] as number[],
}));
const fake = () => state.store as FakeLeaseStore;
const mockExecuteOutboxJob = vi.hoisted(() => vi.fn());

const nextDueAt = (store: FakeLeaseStore): string | null => {
	let min = Number.POSITIVE_INFINITY;
	for (const job of store.jobs) {
		if (job.status === "pending") {
			min = Math.min(min, Date.parse(job.scheduledAt));
		} else if (job.status === "rate_limited") {
			min = Math.min(
				min,
				Math.max(
					Date.parse(job.scheduledAt),
					job.retryAt ? Date.parse(job.retryAt) : Number.NEGATIVE_INFINITY,
				),
			);
		}
	}
	return Number.isFinite(min) ? new Date(min).toISOString() : null;
};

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
	// Two PostgREST reads per call in production (outbox-lease.ts).
	getNextOutboxDueAt: async () => {
		state.probeLog.push(Date.now());
		return nextDueAt(fake());
	},
}));
vi.mock("../campaign-responder-runtime", () => ({
	parseCampaignResponderDraftJobPayload: vi.fn(),
	runCampaignResponderDraftJob: vi.fn(),
}));
vi.mock("../connector-draft-run-runtime", () => ({
	parseConnectorDraftRunJobPayload: vi.fn(),
	runConnectorDraftRunJob: vi.fn(),
}));
vi.mock("../proactive-draft-runtime", () => ({
	runProactiveDraftJob: vi.fn(),
}));
vi.mock("../response-ai-runtime", () => ({
	parseResponseAiAgentJobPayload: vi.fn(),
	runResponseAiAgentJob: vi.fn(),
}));

// ─── Synthetic day ──────────────────────────────────────────────────────────

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DAY_START = Date.parse("2026-11-16T00:00:00.000Z");
/** Jobs per UTC hour: 0 between 21:00 and 05:00, 2-51 by day (F1 range). */
const HOURLY_JOBS = [
	0, 0, 0, 0, 0, 2, 7, 16, 29, 41, 51, 46, 38, 33, 37, 45, 49, 40, 28, 17, 6, 0,
	0, 0,
] as const;
const WORKSPACE_ID = "6f0c3a52-8d1e-4b7a-9c2f-1e5d7a9b3c40";

/** mulberry32: small, seeded, deterministic. */
const seeded = (seed: number) => {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

type PlannedJob = {
	readonly atMs: number;
	readonly jobType: string;
	readonly payload: Record<string, unknown>;
	readonly durationMs: number;
	readonly doorbellDelayMs: number;
};

const JOB_MIX: ReadonlyArray<{
	readonly share: number;
	readonly jobType: string;
	readonly payload: Record<string, unknown>;
	readonly durationMs: readonly [number, number];
}> = [
	{
		share: 0.45,
		jobType: "process_webhook_event",
		payload: { topic: "messages" },
		durationMs: [40, 400],
	},
	{
		share: 0.2,
		jobType: "process_webhook_event",
		payload: { topic: "statuses" },
		durationMs: [30, 250],
	},
	{
		share: 0.15,
		jobType: "message.dispatch",
		payload: { sendMode: "text" },
		durationMs: [150, 900],
	},
	{
		share: 0.1,
		jobType: "template.sync",
		payload: {},
		durationMs: [200, 2_000],
	},
	{
		share: 0.1,
		jobType: "audio.transcribe",
		payload: {},
		durationMs: [1_000, 6_000],
	},
];

const planDay = (): PlannedJob[] => {
	const random = seeded(20_261_118);
	const between = ([min, max]: readonly [number, number]) =>
		Math.round(min + random() * (max - min));
	const jobs: PlannedJob[] = [];
	HOURLY_JOBS.forEach((count, hour) => {
		for (let i = 0; i < count; i++) {
			let pick = random();
			const kind =
				JOB_MIX.find((entry) => {
					pick -= entry.share;
					return pick < 0;
				}) ?? JOB_MIX[0];
			jobs.push({
				atMs: hour * HOUR_MS + Math.floor(random() * HOUR_MS),
				jobType: kind.jobType,
				payload: kind.payload,
				durationMs: between(kind.durationMs),
				doorbellDelayMs: between([20, 50]),
			});
		}
	});
	return jobs.sort((a, b) => a.atMs - b.atMs);
};

// ─── Runner ─────────────────────────────────────────────────────────────────

type Mode = "poll" | "sqs";
type Scenario = { readonly dispatch: Mode; readonly concurrency: number };

const recordingLogger = () => {
	const events: Array<{ readonly at: number; readonly event: string }> = [];
	const record =
		() => (_message: string, payload?: Record<string, unknown>) => {
			if (typeof payload?.event === "string") {
				events.push({ at: Date.now(), event: payload.event });
			}
		};
	const logger: Logger = {
		debug: record(),
		info: record(),
		warn: record(),
		error: record(),
	};
	return { logger, events };
};

const workerEnv = (scenario: Scenario): Record<string, string> => ({
	NODE_ENV: "test",
	WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "3600000",
	WORKER_POLL_INTERVAL_MS: "1000",
	WORKER_DISPATCH_CONCURRENCY: String(scenario.concurrency),
	...(scenario.dispatch === "sqs"
		? {
				WORKER_DISPATCH: "sqs",
				OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: DOORBELL_TEMPLATE,
			}
		: {}),
});

type RunResult = {
	readonly scenario: Scenario;
	readonly jobs: number;
	readonly claimedJobs: number;
	readonly doorbells: number;
	readonly claimsByHour: number[];
	readonly emptyByHour: number[];
	readonly jobsByHour: number[];
	readonly probesByHour: number[];
	readonly dueWakes: number;
	readonly pickupMs: number[];
};

const startScenario = async (
	scenario: Scenario,
	options: { readonly onTick?: () => void } = {},
) => {
	vi.useFakeTimers({ toFake: [...FAKE_TIMERS], now: DAY_START });
	state.store = createFakeLeaseStore();
	state.probeLog = [];
	const sqs = createFakeDoorbellQueues();
	const { logger, events } = recordingLogger();
	const { startWorker } = await import("../worker");
	const handle = startWorker(workerEnv(scenario), {
		logger,
		onTick: options.onTick,
		createDoorbellTransport: () => sqs.transport,
	});
	const enqueue = (job: Omit<PlannedJob, "atMs">) => {
		const row = fake().enqueue({
			jobType: job.jobType,
			payload: job.payload,
			workspaceId: WORKSPACE_ID,
		});
		durations.set(row.id, job.durationMs);
		if (scenario.dispatch === "sqs") {
			const lane = doorbellLaneFor({
				jobType: job.jobType,
				payload: job.payload,
			});
			setTimeout(
				() =>
					sqs.ring({
						id: row.id,
						jobType: row.jobType,
						workspaceId: row.workspaceId,
						createdAt: row.createdAt,
						lane,
					}),
				job.doorbellDelayMs,
			);
		}
		return row;
	};
	const stop = () => runUntilSettled(handle.shutdown(10_000));
	return { handle, sqs, events, enqueue, stop };
};

const durations = new Map<string, number>();
mockExecuteOutboxJob.mockImplementation(async (jobId: string) => {
	await new Promise((resolve) =>
		setTimeout(resolve, durations.get(jobId) ?? 100),
	);
	return { jobType: "harness", summary: "ok" };
});

const hourOf = (atMs: number) => Math.floor((atMs - DAY_START) / HOUR_MS);
const perHour = (timestamps: readonly number[]) => {
	const counts = Array.from({ length: 24 }, () => 0);
	for (const at of timestamps) {
		const hour = hourOf(at);
		if (hour >= 0 && hour < 24) counts[hour] += 1;
	}
	return counts;
};

const runDay = async (scenario: Scenario): Promise<RunResult> => {
	vi.resetModules();
	const plan = planDay();
	const run = await startScenario(scenario);
	for (const job of plan) {
		setTimeout(() => run.enqueue(job), job.atMs);
	}
	await runUntil(DAY_START + DAY_MS);
	const claimLog = [...fake().claimLog];
	const probeLog = [...state.probeLog];
	const pickupMs = fake()
		.jobs.filter((job) => job.startedAt !== null)
		.map((job) => Date.parse(job.startedAt ?? "") - Date.parse(job.createdAt));
	const claimedJobs = fake().jobs.filter(
		(job) => job.startedAt !== null,
	).length;
	const doorbells = run.sqs.stats.delivered;
	const dueWakes = run.events.filter(
		(entry) => entry.event === "outbox.sweep.wake",
	).length;
	await run.stop();
	vi.useRealTimers();
	return {
		scenario,
		jobs: plan.length,
		claimedJobs,
		doorbells,
		claimsByHour: perHour(claimLog.map((entry) => entry.at)),
		emptyByHour: perHour(
			claimLog.filter((entry) => entry.jobId === null).map((e) => e.at),
		),
		jobsByHour: perHour(plan.map((job) => DAY_START + job.atMs)),
		probesByHour: perHour(probeLog),
		dueWakes,
		pickupMs,
	};
};

const percentile = (values: readonly number[], p: number) => {
	if (values.length === 0) return Number.NaN;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
};
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const IDLE_HOURS = HOURLY_JOBS.flatMap((count, hour) =>
	count === 0 ? [hour] : [],
);

const SCENARIOS: readonly Scenario[] = [
	{ dispatch: "poll", concurrency: 1 },
	{ dispatch: "poll", concurrency: 4 },
	{ dispatch: "sqs", concurrency: 1 },
	{ dispatch: "sqs", concurrency: 4 },
];

let dayResults: Promise<RunResult[]> | undefined;
const resultsOfTheDay = () => {
	dayResults ??= (async () => {
		const results: RunResult[] = [];
		for (const scenario of SCENARIOS) results.push(await runDay(scenario));
		printTable(results);
		return results;
	})();
	return dayResults;
};

const printTable = (results: readonly RunResult[]) => {
	const rows = results.map((result) => {
		const claims = sum(result.claimsByHour);
		const empty = sum(result.emptyByHour);
		const idleClaims = sum(IDLE_HOURS.map((h) => result.claimsByHour[h]));
		return {
			scenario: `${result.scenario.dispatch} c${result.scenario.concurrency}`,
			jobs: result.jobs,
			"claims/day": claims,
			"claims/h avg": Math.round(claims / 24),
			"claims/h peak": Math.max(...result.claimsByHour),
			"idle-hour claims/h": Math.round(idleClaims / IDLE_HOURS.length),
			"empty %": Number(((100 * empty) / Math.max(claims, 1)).toFixed(1)),
			"probes/h": Number((sum(result.probesByHour) / 24).toFixed(1)),
			"probe reads/h": Number(((2 * sum(result.probesByHour)) / 24).toFixed(1)),
			doorbells: result.doorbells,
			"due wakes": result.dueWakes,
			"pickup p50 ms": percentile(result.pickupMs, 0.5),
			"pickup p95 ms": percentile(result.pickupMs, 0.95),
		};
	});
	console.log(
		`\nBORD-1091 dispatch harness (24 h synthetic day, ${results[0]?.jobs ?? 0} jobs)\n${JSON.stringify(rows, null, 1)}`,
	);
	console.table(rows);
	const hourly = results.map((result) => ({
		scenario: `${result.scenario.dispatch} c${result.scenario.concurrency}`,
		claimsByHour: result.claimsByHour.join(","),
	}));
	console.log(JSON.stringify({ jobsByHour: HOURLY_JOBS.join(","), hourly }));
};

afterEach(() => {
	vi.useRealTimers();
});

describe("BORD-1091 claims per hour harness (24 h, fake timers)", () => {
	test("RED on base: WORKER_DISPATCH=sqs, one idle hour costs 0 claim RPCs (poll: ~1,800)", async () => {
		vi.resetModules();
		const run = await startScenario({ dispatch: "sqs", concurrency: 1 });
		await runUntil(DAY_START + HOUR_MS);
		const claims = fake().claimCalls;
		const probes = state.probeLog.length;
		await run.stop();
		console.log(
			`idle hour (sqs c1): claims=${claims} probes=${probes} (reads=${2 * probes})`,
		);
		expect(claims).toBe(0);
		// One startup sweep plus one per WORKER_SWEEP_INTERVAL_MS (60 s).
		expect(probes).toBeGreaterThanOrEqual(60);
		expect(probes).toBeLessThanOrEqual(61);
	}, 60_000);

	test("24 h: sqs claims <= jobs + 2 x doorbells + 3 per due wake, and 0 claims in idle hours", async () => {
		const results = await resultsOfTheDay();
		for (const result of results.filter(
			(entry) => entry.scenario.dispatch === "sqs",
		)) {
			const claims = sum(result.claimsByHour);
			const label = `sqs c${result.scenario.concurrency}`;
			expect(result.claimedJobs, `${label} claimed every job`).toBe(
				result.jobs,
			);
			expect(result.doorbells, `${label} one doorbell per job`).toBe(
				result.jobs,
			);
			expect(
				claims,
				`${label}: ${claims} claims for ${result.jobs} jobs, ${result.doorbells} doorbells, ${result.dueWakes} due wakes`,
			).toBeLessThanOrEqual(
				result.jobs + 2 * result.doorbells + 3 * result.dueWakes,
			);
			for (const hour of IDLE_HOURS) {
				expect(result.claimsByHour[hour], `${label} hour ${hour}`).toBe(0);
			}
			// 60 probes/h (two reads each) at the default 60 s sweep.
			for (const probes of result.probesByHour) {
				expect(probes).toBeGreaterThanOrEqual(59);
				expect(probes).toBeLessThanOrEqual(61);
			}
		}
	}, 600_000);

	test("24 h: sqs pickup p95 <= poll pickup p95 + 100 ms (same concurrency)", async () => {
		const results = await resultsOfTheDay();
		for (const concurrency of [1, 4]) {
			const poll = results.find(
				(entry) =>
					entry.scenario.dispatch === "poll" &&
					entry.scenario.concurrency === concurrency,
			);
			const sqs = results.find(
				(entry) =>
					entry.scenario.dispatch === "sqs" &&
					entry.scenario.concurrency === concurrency,
			);
			expect(poll?.claimedJobs).toBe(poll?.jobs);
			expect(
				percentile(sqs?.pickupMs ?? [], 0.95),
				`c${concurrency} pickup p95`,
			).toBeLessThanOrEqual(percentile(poll?.pickupMs ?? [], 0.95) + 100);
		}
	}, 600_000);

	test("RED on base: a rate-limit retry 5 s ahead is claimed at ~5 s with no claims in between, not at the next 60 s sweep", async () => {
		vi.resetModules();
		const run = await startScenario({ dispatch: "sqs", concurrency: 1 });
		await runUntil(DAY_START + 10_000);
		let failedAt = 0;
		mockExecuteOutboxJob.mockImplementationOnce(async () => {
			failedAt = Date.now();
			throw Object.assign(new Error("Meta rate limit (131049)"), {
				metaRateLimitCode: 131_049,
				retryAfterMs: 5_000,
			});
		});
		const job = run.enqueue({
			jobType: "message.dispatch",
			payload: { sendMode: "text" },
			durationMs: 100,
			doorbellDelayMs: 30,
		});
		await runUntil(DAY_START + 30_000);
		const claims = fake().claimLog.filter((entry) => entry.jobId === job.id);
		const between = fake().claimLog.filter(
			(entry) => entry.at > failedAt && entry.at < failedAt + 5_000,
		);
		await run.stop();
		expect(failedAt).toBeGreaterThan(0);
		expect(fake().byId(job.id)).toMatchObject({
			status: "completed",
			completions: 1,
			rateLimitCount: 1,
		});
		expect(claims).toHaveLength(2);
		const retryDelayMs = (claims[1]?.at ?? 0) - failedAt;
		console.log(
			`rate-limit retry claimed ${retryDelayMs} ms after the failure; claims in between: ${between.length}`,
		);
		expect(retryDelayMs).toBeGreaterThanOrEqual(5_000);
		expect(retryDelayMs).toBeLessThanOrEqual(6_500);
		expect(between).toHaveLength(0);
	}, 60_000);
});
