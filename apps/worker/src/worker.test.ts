import { randomUUID } from "node:crypto";
import { JobQueue, type WorkerEnv } from "@repo/domain";
import type { Logger } from "@repo/observability";
import { classifyMetaSendError } from "@repo/whatsapp";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const nowIso = () => new Date().toISOString();

const mockOutboxJob = (
	overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
	id: randomUUID(),
	workspaceId: "workspace-1",
	jobType: "process_webhook_event",
	status: "pending" as const,
	priority: 100,
	createdAt: nowIso(),
	scheduledAt: nowIso(),
	attemptCount: 0,
	maxAttempts: 10,
	dedupeKey: undefined,
	payloadSummary: "No payload",
	...overrides,
});

const mockClaimNextOutboxJob = vi.fn();
const mockClaimNextRealtimeOutboxJob = vi.fn();
const mockCompleteOutboxJob = vi.fn();
const mockExecuteOutboxJob = vi.fn();
const mockFailOutboxJob = vi.fn();
const mockRateLimitOutboxJob = vi.fn();
const mockGetOutboxBacklogSnapshot = vi.fn();
const mockListOutboxJobs = vi.fn();
const mockCreateAdminClient = vi.fn();
const mockRunCampaignResponderDraftJob = vi.hoisted(() => vi.fn());
const mockParseCampaignResponderDraftJobPayload = vi.hoisted(() =>
	vi.fn((payload) => payload),
);
const mockRunConnectorDraftRunJob = vi.hoisted(() => vi.fn());
const mockParseConnectorDraftRunJobPayload = vi.hoisted(() =>
	vi.fn((payload) => payload),
);

const createMockLogger = (): Logger => ({
	debug: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
});

vi.mock("./campaign-responder-runtime", () => ({
	parseCampaignResponderDraftJobPayload:
		mockParseCampaignResponderDraftJobPayload,
	runCampaignResponderDraftJob: mockRunCampaignResponderDraftJob,
}));

vi.mock("./connector-draft-run-runtime", () => ({
	parseConnectorDraftRunJobPayload: mockParseConnectorDraftRunJobPayload,
	runConnectorDraftRunJob: mockRunConnectorDraftRunJob,
}));

// Mock @repo/database so tests don't need a real Supabase connection. The
// worker now uses the fenced lease API (BORD-1089); these adapters keep the
// original per-call mocks so the routing/logging assertions below stay as-is.
const leaseOf = (job: Record<string, unknown> | null | undefined) =>
	job
		? {
				job,
				leaseToken: "lease-token-1",
				leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
				rateLimitCount: 0,
			}
		: null;
const mockHeartbeatOutboxJobLease = vi.fn(async () =>
	new Date(Date.now() + 120_000).toISOString(),
);

vi.mock("@repo/database", () => ({
	claimNextOutboxJobLease: async (input: {
		readonly includeJobTypes?: readonly string[];
	}) =>
		leaseOf(
			await mockClaimNextOutboxJob(undefined, undefined, input.includeJobTypes),
		),
	claimNextRealtimeOutboxJobLease: async () =>
		leaseOf(await mockClaimNextRealtimeOutboxJob()),
	createAdminClient: mockCreateAdminClient,
	completeOutboxJobLease: async (input: { readonly jobId: string }) =>
		mockCompleteOutboxJob(input.jobId),
	executeOutboxJob: mockExecuteOutboxJob,
	failOutboxJobLease: async (input: {
		readonly jobId: string;
		readonly errorMessage: string;
		readonly retryAt?: string;
		readonly outcome: string;
	}) =>
		input.outcome === "rate_limited"
			? mockRateLimitOutboxJob(input.jobId, input.retryAt)
			: mockFailOutboxJob(input.jobId, input.errorMessage, input.retryAt),
	getOutboxBacklogSnapshot: mockGetOutboxBacklogSnapshot,
	heartbeatOutboxJobLease: mockHeartbeatOutboxJobLease,
	listOutboxJobs: mockListOutboxJobs,
}));

describe("worker cycle", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		mockClaimNextOutboxJob.mockReset();
		mockClaimNextRealtimeOutboxJob.mockReset();
		mockCompleteOutboxJob.mockReset();
		mockExecuteOutboxJob.mockReset();
		mockFailOutboxJob.mockReset();
		mockRateLimitOutboxJob.mockReset();
		mockGetOutboxBacklogSnapshot.mockReset();
		mockGetOutboxBacklogSnapshot.mockResolvedValue({
			observedAt: nowIso(),
			nextDuePending: null,
			pendingCount: 0,
		});
		mockListOutboxJobs.mockReset();
		mockCreateAdminClient.mockReset();
		mockCreateAdminClient.mockReturnValue({ from: vi.fn() });
		mockRunCampaignResponderDraftJob.mockReset();
		mockParseCampaignResponderDraftJobPayload.mockClear();
		mockParseCampaignResponderDraftJobPayload.mockImplementation(
			(payload) => payload,
		);
		mockRunConnectorDraftRunJob.mockReset();
		mockParseConnectorDraftRunJobPayload.mockClear();
		mockParseConnectorDraftRunJobPayload.mockImplementation(
			(payload) => payload,
		);
	});

	afterEach(() => {
		vi.resetModules();
		vi.useRealTimers();
	});

	test("processes queued jobs", async () => {
		const { runWorkerCycle } = await import("./worker");
		const queue = new JobQueue();
		queue.enqueue({ task: "demo" });
		await runWorkerCycle(queue);
		expect(queue.stats().processed).toBe(1);
	});

	test("processes the next outbox job when no in-memory queue is provided", async () => {
		const pendingJob = mockOutboxJob({ id: "pending-job-1" });
		mockClaimNextOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "running",
			startedAt: nowIso(),
			attemptCount: 1,
		});
		mockExecuteOutboxJob.mockResolvedValueOnce({
			jobType: "process_webhook_event",
			summary: "executed pending-job-1",
		});
		mockCompleteOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "completed",
			finishedAt: nowIso(),
		});

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle();

		expect(mockClaimNextOutboxJob).toHaveBeenCalled();
		expect(mockExecuteOutboxJob).toHaveBeenCalled();
		expect(mockCompleteOutboxJob).toHaveBeenCalled();
	});

	test("default loop claims any job type (no fast-lane exclusion)", async () => {
		mockClaimNextOutboxJob.mockResolvedValueOnce(null);
		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle();
		// Called with (workspaceId, excludeJobTypes). Default cycle => no exclusion.
		const call = mockClaimNextOutboxJob.mock.calls[0] ?? [];
		expect(call[1]).toBeUndefined();
	});

	test("realtime-lane loop claims only inbound and realtime work through the dedicated picker", async () => {
		mockClaimNextRealtimeOutboxJob.mockResolvedValueOnce(null);
		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, undefined, undefined, {
			onlyRealtimeJobs: true,
		});
		expect(mockClaimNextRealtimeOutboxJob).toHaveBeenCalledTimes(1);
		expect(mockClaimNextOutboxJob).not.toHaveBeenCalled();
	});

	test("slow-lane loop (onlySlowJobs) claims only slow LLM job types via the include filter", async () => {
		mockClaimNextOutboxJob.mockResolvedValueOnce(null);
		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, undefined, undefined, {
			onlySlowJobs: true,
		});
		// Called with (workspaceId, excludeJobTypes, includeJobTypes).
		const call = mockClaimNextOutboxJob.mock.calls[0] ?? [];
		expect(call[1]).toBeUndefined();
		expect(call[2]).toEqual([
			"connector.draft_run",
			"connector.proactive_draft",
			"agent.run",
			"campaign.responder.draft",
			"audio.transcribe",
		]);
	});

	test("routes campaign.responder.draft jobs to the worker campaign responder runtime", async () => {
		const pendingJob = mockOutboxJob({
			id: "campaign-responder-job-1",
			jobType: "campaign.responder.draft",
			payload: { enabled: true, inboundMessageId: "inbound-1" },
		});
		mockClaimNextOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "running",
			startedAt: nowIso(),
			attemptCount: 1,
		});
		mockRunCampaignResponderDraftJob.mockResolvedValueOnce({
			jobType: "campaign.responder.draft",
			summary: "created campaign responder draft",
		});
		mockCompleteOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "completed",
			finishedAt: nowIso(),
		});

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle();

		expect(mockExecuteOutboxJob).not.toHaveBeenCalled();
		expect(mockParseCampaignResponderDraftJobPayload).toHaveBeenCalledWith(
			pendingJob.payload,
		);
		expect(mockRunCampaignResponderDraftJob).toHaveBeenCalledWith(
			expect.objectContaining({
				job: expect.objectContaining({
					id: "campaign-responder-job-1",
					jobType: "campaign.responder.draft",
				}),
				payload: pendingJob.payload,
			}),
		);
		expect(mockCompleteOutboxJob).toHaveBeenCalledWith(
			"campaign-responder-job-1",
		);
	});

	test("routes connector.draft_run jobs to the connector draft-run runtime", async () => {
		const pendingJob = mockOutboxJob({
			id: "connector-draft-run-job-1",
			jobType: "connector.draft_run",
			payload: { enabled: true, connectorId: "gb-customer-agent" },
		});
		mockClaimNextOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "running",
			startedAt: nowIso(),
			attemptCount: 1,
		});
		mockRunConnectorDraftRunJob.mockResolvedValueOnce({
			jobType: "connector.draft_run",
			summary: "created connector draft",
		});
		mockCompleteOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "completed",
			finishedAt: nowIso(),
		});

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle();

		expect(mockExecuteOutboxJob).not.toHaveBeenCalled();
		expect(mockParseConnectorDraftRunJobPayload).toHaveBeenCalledWith(
			pendingJob.payload,
		);
		expect(mockRunConnectorDraftRunJob).toHaveBeenCalledWith(
			expect.objectContaining({
				job: expect.objectContaining({
					id: "connector-draft-run-job-1",
					jobType: "connector.draft_run",
				}),
				payload: pendingJob.payload,
			}),
		);
		expect(mockCompleteOutboxJob).toHaveBeenCalledWith(
			"connector-draft-run-job-1",
		);
	});

	test("logs queue and scheduled latency with safe job metadata when claiming a job", async () => {
		const logger = createMockLogger();
		mockClaimNextOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({
				id: "latency-job-1",
				workspaceId: "workspace-latency",
				status: "running",
				priority: 25,
				createdAt: "2026-04-30T10:00:00.000Z",
				scheduledAt: "2026-04-30T10:00:03.000Z",
				startedAt: "2026-04-30T10:00:05.000Z",
				attemptCount: 2,
				maxAttempts: 7,
			}),
		);
		mockExecuteOutboxJob.mockResolvedValueOnce({
			jobType: "process_webhook_event",
			summary: "executed latency-job-1",
		});
		mockCompleteOutboxJob.mockResolvedValueOnce(null);

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, logger);

		expect(logger.info).toHaveBeenCalledWith(
			"Processing outbox job",
			expect.objectContaining({
				attemptCount: 2,
				createdAt: "2026-04-30T10:00:00.000Z",
				jobId: "latency-job-1",
				jobType: "process_webhook_event",
				maxAttempts: 7,
				priority: 25,
				queueLatencyMs: 5000,
				scheduledAt: "2026-04-30T10:00:03.000Z",
				scheduledDelayMs: 2000,
				startedAt: "2026-04-30T10:00:05.000Z",
				status: "running",
				workspaceId: "workspace-latency",
			}),
		);
	});

	test("logs execution duration and safe job metadata when a job completes", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-04-30T10:00:05.000Z"));
		const logger = createMockLogger();
		mockClaimNextOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({
				id: "completed-job-1",
				workspaceId: "workspace-complete",
				status: "running",
				createdAt: "2026-04-30T10:00:00.000Z",
				scheduledAt: "2026-04-30T10:00:02.000Z",
				startedAt: "2026-04-30T10:00:05.000Z",
			}),
		);
		mockExecuteOutboxJob.mockImplementationOnce(async () => {
			vi.setSystemTime(new Date("2026-04-30T10:00:06.234Z"));
			return {
				jobType: "process_webhook_event",
				summary: "executed completed-job-1",
			};
		});
		mockCompleteOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({
				id: "completed-job-1",
				workspaceId: "workspace-complete",
				status: "completed",
			}),
		);

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, logger);

		expect(mockCompleteOutboxJob).toHaveBeenCalledWith("completed-job-1");
		expect(logger.info).toHaveBeenCalledWith(
			"Completed outbox job execution",
			expect.objectContaining({
				executionDurationMs: 1234,
				jobId: "completed-job-1",
				queueLatencyMs: 5000,
				scheduledDelayMs: 3000,
				workspaceId: "workspace-complete",
			}),
		);
	});

	test("does not log completion when a running job was cancelled before completion update", async () => {
		const logger = createMockLogger();
		mockClaimNextOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({
				id: "cancelled-before-complete-job",
				status: "running",
				startedAt: nowIso(),
			}),
		);
		mockExecuteOutboxJob.mockResolvedValueOnce({
			jobType: "process_webhook_event",
			summary: "side effect already returned",
		});
		mockCompleteOutboxJob.mockResolvedValueOnce(null);

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, logger);

		expect(logger.warn).toHaveBeenCalledWith(
			"Outbox job completion skipped because job was no longer running",
			expect.objectContaining({ jobId: "cancelled-before-complete-job" }),
		);
		expect(logger.info).not.toHaveBeenCalledWith(
			"Completed outbox job execution",
			expect.anything(),
		);
	});

	test("logs execution duration and safe job metadata when a job fails", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-04-30T10:00:05.000Z"));
		const logger = createMockLogger();
		mockClaimNextOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({
				id: "failed-job-1",
				workspaceId: "workspace-failed",
				status: "running",
				createdAt: "2026-04-30T10:00:00.000Z",
				scheduledAt: "2026-04-30T10:00:02.000Z",
				startedAt: "2026-04-30T10:00:05.000Z",
				attemptCount: 1,
				maxAttempts: 3,
			}),
		);
		mockExecuteOutboxJob.mockImplementationOnce(async () => {
			vi.setSystemTime(new Date("2026-04-30T10:00:05.750Z"));
			throw new Error("provider unavailable");
		});
		mockFailOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({ id: "failed-job-1", status: "pending" }),
		);

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, logger);

		expect(logger.error).toHaveBeenCalledWith(
			"Outbox job failed",
			expect.objectContaining({
				executionDurationMs: 750,
				jobId: "failed-job-1",
				queueLatencyMs: 5000,
				scheduledDelayMs: 3000,
				workspaceId: "workspace-failed",
			}),
		);
		expect(logger.info).toHaveBeenCalledWith(
			"Scheduling job retry with backoff",
			expect.objectContaining({
				attemptCount: 1,
				executionDurationMs: 750,
				jobId: "failed-job-1",
				maxAttempts: 3,
				workspaceId: "workspace-failed",
			}),
		);
	});

	test("schedules a MM API 'template still syncing' (134101) retry 10 minutes out, not after 30 s", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-04-30T10:00:05.000Z"));
		const logger = createMockLogger();
		mockClaimNextOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({
				id: "mm-syncing-job",
				jobType: "message.dispatch",
				status: "running",
				createdAt: "2026-04-30T10:00:00.000Z",
				scheduledAt: "2026-04-30T10:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 10,
			}),
		);
		// The error handleFailedMetaSend throws for a backoff-class MM rejection.
		const syncing = classifyMetaSendError({ code: 134101, api: "mm" });
		mockExecuteOutboxJob.mockImplementationOnce(async () => {
			throw Object.assign(
				new Error("MM API dispatch failed: (#134101) Template still syncing"),
				{
					metaErrorClass: syncing.errorClass,
					retryAfterMs: syncing.retryAfterMs,
				},
			);
		});
		mockFailOutboxJob.mockResolvedValueOnce(
			mockOutboxJob({ id: "mm-syncing-job", status: "pending" }),
		);

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, logger);

		expect(mockFailOutboxJob).toHaveBeenCalledWith(
			"mm-syncing-job",
			"MM API dispatch failed: (#134101) Template still syncing",
			"2026-04-30T10:10:05.000Z",
		);
		expect(mockRateLimitOutboxJob).not.toHaveBeenCalled();
		expect(logger.info).toHaveBeenCalledWith(
			"Scheduling job retry with backoff",
			expect.objectContaining({
				jobId: "mm-syncing-job",
				delayMs: 600_000,
				retryAt: "2026-04-30T10:10:05.000Z",
			}),
		);
	});

	test("logs an interval-bound backlog snapshot before polling when observability interval is due", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-04-30T10:00:00.000Z"));
		const logger = createMockLogger();
		const snapshot = {
			observedAt: "2026-04-30T10:00:00.000Z",
			nextDuePending: {
				attemptCount: 1,
				createdAt: "2026-04-30T09:59:00.000Z",
				jobId: "oldest-job-1",
				jobType: "message.dispatch",
				maxAttempts: 10,
				priority: 80,
				scheduledAt: "2026-04-30T09:59:10.000Z",
				status: "pending",
				workspaceId: "workspace-oldest",
			},
			pendingCount: 7,
		};
		mockGetOutboxBacklogSnapshot.mockResolvedValueOnce(snapshot);
		mockClaimNextOutboxJob.mockResolvedValueOnce(null);

		const { runWorkerCycle } = await import("./worker");
		const env = {
			NODE_ENV: "production",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: 60_000,
			WORKER_POLL_INTERVAL_MS: 1000,
			WORKER_DISPATCH_CONCURRENCY: 1,
			WORKER_FAST_LANE_RESERVED: 0,
			WORKER_SLOW_LANE_RESERVED: 0,
		} satisfies WorkerEnv;
		await runWorkerCycle(undefined, logger, env);

		expect(mockGetOutboxBacklogSnapshot).toHaveBeenCalledTimes(1);
		expect(logger.info).toHaveBeenCalledWith(
			"Outbox backlog snapshot",
			expect.objectContaining({
				nextDuePending: snapshot.nextDuePending,
				nextDuePendingAgeMs: 60_000,
				observedAt: snapshot.observedAt,
				pendingCount: 7,
			}),
		);
		expect(mockClaimNextOutboxJob).toHaveBeenCalledTimes(1);
	});

	test("does not read backlog snapshot before the observability interval elapses", async () => {
		vi.useFakeTimers();
		const logger = createMockLogger();
		mockClaimNextOutboxJob.mockResolvedValue(null);
		const env = {
			NODE_ENV: "production",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: 60_000,
			WORKER_POLL_INTERVAL_MS: 1000,
			WORKER_DISPATCH_CONCURRENCY: 1,
			WORKER_FAST_LANE_RESERVED: 0,
			WORKER_SLOW_LANE_RESERVED: 0,
		} satisfies WorkerEnv;

		vi.setSystemTime(new Date("2026-04-30T10:00:00.000Z"));
		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle(undefined, logger, env);
		vi.setSystemTime(new Date("2026-04-30T10:00:30.000Z"));
		await runWorkerCycle(undefined, logger, env);

		expect(mockGetOutboxBacklogSnapshot).toHaveBeenCalledTimes(1);
	});

	test("startWorker logs safe runtime configuration fields", async () => {
		vi.useFakeTimers();
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
		const { startWorker } = await import("./worker");

		const worker = startWorker({
			NODE_ENV: "production",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "30000",
			WORKER_POLL_INTERVAL_MS: "2500",
		});
		worker.stop();

		const startupLine = logSpy.mock.calls
			.map(([line]) => String(line))
			.find((line) => line.includes('"message":"Worker starting"'));
		expect(startupLine).toBeDefined();
		expect(JSON.parse(startupLine ?? "{}")).toMatchObject({
			message: "Worker starting",
			payload: {
				nodeEnv: "production",
				outboxObservabilityIntervalMs: 30_000,
				pollIntervalMs: 2500,
				dispatchConcurrency: 1,
			},
		});
	});

	test("startWorker spawns N parallel dispatch loops when WORKER_DISPATCH_CONCURRENCY > 1", async () => {
		vi.useFakeTimers();
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

		mockClaimNextOutboxJob.mockResolvedValue(null); // No work available — every loop returns quickly.

		const { startWorker } = await import("./worker");
		const worker = startWorker({
			NODE_ENV: "production",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "60000",
			WORKER_POLL_INTERVAL_MS: "100",
			WORKER_DISPATCH_CONCURRENCY: "4",
		});

		// Advance past the staggered initial delays (100ms + i*25ms for i in 0..3)
		// plus one extra poll interval so each loop has executed at least one cycle.
		await vi.advanceTimersByTimeAsync(300);
		worker.stop();

		const startupLine = logSpy.mock.calls
			.map(([line]) => String(line))
			.find((line) => line.includes('"message":"Worker starting"'));
		expect(JSON.parse(startupLine ?? "{}")).toMatchObject({
			payload: { dispatchConcurrency: 4 },
		});

		// 4 loops × at least 1 claim each in the 300ms window.
		expect(mockClaimNextOutboxJob.mock.calls.length).toBeGreaterThanOrEqual(4);
	});

	test("startWorker assigns configured reserved loops to realtime and slow pickers", async () => {
		vi.useFakeTimers();
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		mockClaimNextRealtimeOutboxJob.mockResolvedValue(null);
		mockClaimNextOutboxJob.mockResolvedValue(null);

		const { startWorker } = await import("./worker");
		const worker = startWorker({
			NODE_ENV: "production",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "60000",
			WORKER_POLL_INTERVAL_MS: "100",
			WORKER_DISPATCH_CONCURRENCY: "5",
			WORKER_FAST_LANE_RESERVED: "2",
			WORKER_SLOW_LANE_RESERVED: "1",
		});

		await vi.advanceTimersByTimeAsync(240);
		worker.stop();

		expect(
			mockClaimNextRealtimeOutboxJob.mock.calls.length,
		).toBeGreaterThanOrEqual(2);
		const slowLaneClaims = mockClaimNextOutboxJob.mock.calls.filter(
			(call) =>
				Array.isArray(call[2]) && call[2].includes("connector.proactive_draft"),
		);
		expect(slowLaneClaims.length).toBeGreaterThanOrEqual(1);
	});

	test("startWorker continues dispatching after a worker cycle throws", async () => {
		vi.useFakeTimers();
		const errSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);

		// First call throws synchronously (claim error); subsequent calls return null.
		mockClaimNextOutboxJob.mockReset();
		mockClaimNextOutboxJob
			.mockRejectedValueOnce(new Error("transient claim error"))
			.mockResolvedValue(null);

		const { startWorker } = await import("./worker");
		const worker = startWorker({
			NODE_ENV: "production",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "60000",
			WORKER_POLL_INTERVAL_MS: "50",
			WORKER_DISPATCH_CONCURRENCY: "1",
		});

		// Advance past the initial delay + first throw. The backoff after the
		// error is ~1000ms (±20% jitter), so we need to advance well past that
		// to reach the follow-up call.
		await vi.advanceTimersByTimeAsync(2000);
		worker.stop();

		// We expect at least the throwing call + 1 follow-up call (the loop survived
		// the throw and went around again after backoff).
		expect(mockClaimNextOutboxJob.mock.calls.length).toBeGreaterThanOrEqual(2);

		// Loop-level error was logged but not re-thrown.
		const errorLine = errSpy.mock.calls
			.map(([line]) => String(line))
			.find((line) => line.includes("Worker cycle threw"));
		expect(errorLine).toBeDefined();
	});
});
