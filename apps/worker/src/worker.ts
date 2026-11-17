import "./load-env";
import {
	claimNextOutboxJobLease,
	claimNextRealtimeOutboxJobLease,
	completeOutboxJobLease,
	createAdminClient,
	executeOutboxJob,
	failOutboxJobLease,
	getOutboxBacklogSnapshot,
	heartbeatOutboxJobLease,
	type OutboxJobLease,
} from "@repo/database";
import {
	JobQueue,
	type OutboxJob,
	parseWorkerEnv,
	type WorkerEnv,
} from "@repo/domain";
import { createLogger, type Logger } from "@repo/observability";
import {
	parseCampaignResponderDraftJobPayload,
	runCampaignResponderDraftJob,
} from "./campaign-responder-runtime";
import {
	parseConnectorDraftRunJobPayload,
	runConnectorDraftRunJob,
} from "./connector-draft-run-runtime";
import { runProactiveDraftJob } from "./proactive-draft-runtime";
import {
	parseResponseAiAgentJobPayload,
	runResponseAiAgentJob,
} from "./response-ai-runtime";
import {
	classifyJobError,
	decideFailure,
	jobAgeAtClaimMs,
	STALE_GUARDED_JOB_TYPES,
} from "./retry-policy";
import { Sentry } from "./sentry";
import type { DrainResult } from "./shutdown";
import {
	parseWorkerRuntimeConfig,
	type WorkerRuntimeConfig,
} from "./worker-config";

// Worker build marker: logged at startup so it is easy to prove which worker
// build is live after a deploy (any platform).
const WORKER_BUILD_MARKER = "bord-1089-worker-hygiene" as const;

// Slow, loop-occupying job types: LLM generation that holds a dispatch loop for
// 30-60s each. A reserved subset of loops (WORKER_FAST_LANE_RESERVED) excludes
// these so the fast critical path (inbound webhook persistence, outbound message
// dispatch) is never fully starved when proactive drafts flood the queue.
const SLOW_OUTBOX_JOB_TYPES = [
	"connector.draft_run",
	"connector.proactive_draft",
	"agent.run",
	"campaign.responder.draft",
	"audio.transcribe",
] as const;

type SafeOutboxJobMetrics = {
	readonly jobId: string;
	readonly workspaceId: string;
	readonly jobType: string;
	readonly priority: number;
	readonly attemptCount: number;
	readonly maxAttempts: number;
	readonly status: string;
	readonly createdAt: string;
	readonly scheduledAt: string;
	readonly startedAt?: string;
	readonly queueLatencyMs?: number;
	readonly scheduledDelayMs?: number;
};

let lastBacklogSnapshotLoggedAt = 0;

export const safeDurationMs = (
	startIso: string | undefined,
	endIso: string | undefined,
): number | undefined => {
	if (!startIso || !endIso) {
		return undefined;
	}

	const startMs = Date.parse(startIso);
	const endMs = Date.parse(endIso);
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
		return undefined;
	}

	return Math.max(0, endMs - startMs);
};

// Lifecycle logs carry identifiers and timings only, never payload contents.
const safeOutboxJobMetrics = (job: {
	readonly id: string;
	readonly workspaceId: string;
	readonly jobType: string;
	readonly priority: number;
	readonly attemptCount: number;
	readonly maxAttempts: number;
	readonly status: string;
	readonly createdAt: string;
	readonly scheduledAt: string;
	readonly startedAt?: string;
}): SafeOutboxJobMetrics => ({
	jobId: job.id,
	workspaceId: job.workspaceId,
	jobType: job.jobType,
	priority: job.priority,
	attemptCount: job.attemptCount,
	maxAttempts: job.maxAttempts,
	status: job.status,
	createdAt: job.createdAt,
	scheduledAt: job.scheduledAt,
	startedAt: job.startedAt,
	queueLatencyMs: safeDurationMs(job.createdAt, job.startedAt),
	scheduledDelayMs: safeDurationMs(job.scheduledAt, job.startedAt),
});

const maybeLogBacklogSnapshot = async (logger: Logger, env: WorkerEnv) => {
	const nowMs = Date.now();
	if (
		nowMs - lastBacklogSnapshotLoggedAt <
		env.WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS
	) {
		return;
	}

	lastBacklogSnapshotLoggedAt = nowMs;
	try {
		const snapshot = await getOutboxBacklogSnapshot();
		logger.info("Outbox backlog snapshot", {
			...snapshot,
			nextDuePendingAgeMs: safeDurationMs(
				snapshot.nextDuePending?.createdAt,
				snapshot.observedAt,
			),
		});
	} catch (error) {
		logger.warn("Outbox backlog snapshot unavailable", { err: error });
	}
};

export type WorkerCycleOutcome = "processed" | "idle";

/** A claimed job whose outcome has not been written yet. */
export type InFlightJob = {
	readonly jobId: string;
	readonly jobType: string;
	readonly workspaceId: string;
	/** Stop heartbeating so the lease can expire (shutdown deadline). */
	readonly abandon: () => void;
};

export type WorkerCycleOptions = {
	readonly onlyRealtimeJobs?: boolean;
	readonly onlySlowJobs?: boolean;
	readonly config?: WorkerRuntimeConfig;
	/** Liveness signal: called after every successful lease heartbeat. */
	readonly onTick?: () => void;
	/** Called right after a claim returned a job, before it runs. */
	readonly onClaimed?: () => void;
	/** Registers a claimed job until its outcome is written; returns unregister. */
	readonly trackInFlight?: (job: InFlightJob) => () => void;
};

type JobRunResult = {
	readonly jobType: string;
	readonly summary: string;
} | null;

// Handler routing is unchanged; handler bodies live in the runtimes and in
// executeOutboxJob (packages/database).
const executeClaimedJob = async (job: OutboxJob): Promise<JobRunResult> => {
	if (job.jobType === "agent.run") {
		return runResponseAiAgentJob({
			admin: createAdminClient(),
			job,
			payload: parseResponseAiAgentJobPayload(job.payload),
		});
	}
	if (job.jobType === "campaign.responder.draft") {
		return runCampaignResponderDraftJob({
			admin: createAdminClient(),
			job,
			payload: parseCampaignResponderDraftJobPayload(job.payload),
		});
	}
	if (job.jobType === "connector.draft_run") {
		return runConnectorDraftRunJob({
			admin: createAdminClient(),
			job,
			payload: parseConnectorDraftRunJobPayload(job.payload),
		});
	}
	if (job.jobType === "connector.proactive_draft") {
		return runProactiveDraftJob({
			admin: createAdminClient(),
			job,
		});
	}
	return executeOutboxJob(job.id);
};

/**
 * Extends the lease every `leaseHeartbeatMs` while the job runs. Stops on the
 * first "lease lost" answer (the job was re-claimed or cancelled); the final
 * complete/fail is fenced anyway, so the job's outcome is never written twice.
 */
const startLeaseHeartbeat = (input: {
	readonly lease: OutboxJobLease;
	readonly config: WorkerRuntimeConfig;
	readonly logger: Logger;
	readonly metrics: SafeOutboxJobMetrics;
	readonly onTick?: () => void;
}) => {
	let stopped = false;
	let lost = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const leaseSeconds = Math.ceil(input.config.leaseMs / 1000);

	const beat = async () => {
		if (stopped) return;
		try {
			const expiresAt = await heartbeatOutboxJobLease({
				jobId: input.lease.job.id,
				leaseToken: input.lease.leaseToken,
				leaseSeconds,
			});
			if (stopped) return;
			if (expiresAt === null) {
				lost = true;
				stopped = true;
				input.logger.warn("Outbox job lease heartbeat failed", {
					event: "outbox.job.heartbeat_failed",
					reason: "lease_lost",
					...input.metrics,
				});
				return;
			}
			input.onTick?.();
		} catch (error) {
			if (stopped) return;
			// Transient: the lease is still ours until it expires; keep trying.
			input.logger.warn("Outbox job lease heartbeat failed", {
				event: "outbox.job.heartbeat_failed",
				reason: "error",
				err: error,
				...input.metrics,
			});
		}
		schedule();
	};

	const schedule = () => {
		if (stopped) return;
		timer = setTimeout(() => void beat(), input.config.leaseHeartbeatMs);
	};

	schedule();
	return {
		stop: () => {
			stopped = true;
			if (timer) clearTimeout(timer);
		},
		get lost() {
			return lost;
		},
	};
};

const recordJobFailure = async (input: {
	readonly lease: OutboxJobLease;
	readonly error: unknown;
	readonly logger: Logger;
	readonly config: WorkerRuntimeConfig;
	readonly metrics: SafeOutboxJobMetrics;
	readonly executionDurationMs?: number;
}) => {
	const { lease, error, logger, metrics, executionDurationMs } = input;
	const { job } = lease;
	logger.error("Outbox job failed", {
		event: "outbox.job.failed",
		...metrics,
		err: error,
		executionDurationMs,
	});

	const errorMessage =
		error instanceof Error ? error.message : "Unknown worker failure";
	const attemptCount = job.attemptCount ?? 1;
	const maxAttempts = job.maxAttempts ?? 10;
	const decision = decideFailure({
		jobType: job.jobType,
		attemptCount,
		maxAttempts,
		rateLimitCount: lease.rateLimitCount,
		retryDeadlineAt: lease.retryDeadlineAt,
		failure: classifyJobError(error),
		nowMs: Date.now(),
		policy: input.config,
	});

	const written = await failOutboxJobLease({
		jobId: job.id,
		leaseToken: lease.leaseToken,
		outcome: decision.outcome,
		errorMessage,
		...(decision.outcome === "dead_letter"
			? {}
			: {
					retryAt: decision.retryAt,
					retryDeadlineAt: decision.retryDeadlineAt,
				}),
	});
	if (!written) {
		logger.warn(
			"Outbox job failure update skipped because the lease was lost",
			{
				event: "outbox.job.lease_lost",
				...metrics,
				outcome: decision.outcome,
				executionDurationMs,
			},
		);
		return;
	}

	if (decision.outcome === "rate_limited") {
		logger.info("[RATE_LIMIT] Scheduling rate-limited job for retry", {
			event: "outbox.job.rate_limited",
			...metrics,
			code: decision.code,
			executionDurationMs,
			retryAfter: decision.retryAt,
			rateLimitCount: decision.rateLimitCount,
			maxRateLimitRetries: input.config.maxRateLimitRetries,
			retryDeadlineAt: decision.retryDeadlineAt,
			resultingStatus: written.status,
		});
		return;
	}

	if (decision.outcome === "retry") {
		logger.info("Scheduling job retry with backoff", {
			event: "outbox.job.retry_scheduled",
			...metrics,
			attemptCount,
			maxAttempts,
			delayMs: decision.delayMs,
			executionDurationMs,
			retryAt: decision.retryAt,
			retryDeadlineAt: decision.retryDeadlineAt,
			resultingStatus: written.status,
		});
		return;
	}

	logger.warn("Outbox job dead-lettered", {
		event: "outbox.job.dead_lettered",
		...metrics,
		reason: decision.reason,
		attemptCount,
		maxAttempts,
		rateLimitCount: lease.rateLimitCount,
		executionDurationMs,
	});
	// Dead-lettered jobs are real incidents (an action was never delivered).
	// Retries are not captured, to avoid noise from transient failures.
	Sentry.captureException(
		error instanceof Error ? error : new Error(errorMessage),
		{
			extra: {
				...metrics,
				executionDurationMs,
				attemptCount,
				maxAttempts,
				deadLetterReason: decision.reason,
			},
			tags: {
				jobType: job.jobType,
				workspaceId: job.workspaceId,
				outcome: "dead_letter",
			},
		},
	);
};

export const runWorkerCycle = async (
	queue?: JobQueue,
	logger: Logger = createLogger("worker-cycle"),
	env: WorkerEnv = parseWorkerEnv(),
	options: WorkerCycleOptions = {},
): Promise<WorkerCycleOutcome> => {
	if (queue) {
		const job = queue.dequeue();
		if (!job) {
			logger.debug("No in-memory job available");
			return "idle";
		}

		try {
			logger.info("Processing in-memory job", { jobId: job.id });
			await Promise.resolve();
			queue.markProcessed(job);
		} catch (error) {
			logger.error("In-memory job failed", { err: error, jobId: job.id });
			queue.markFailed(job);
		}

		return "processed";
	}

	await maybeLogBacklogSnapshot(logger, env);

	const config = options.config ?? parseWorkerRuntimeConfig();
	const leaseSeconds = Math.ceil(config.leaseMs / 1000);
	// Lane reservation (see SLOW_OUTBOX_JOB_TYPES; lanes are reworked in
	// BORD-1090):
	// • onlyRealtimeJobs: actual inbound/user-preference webhooks and
	//   customer-visible outbound work, excluding slow LLM work and campaign /
	//   status traffic (2026-07-21 incident).
	// • onlySlowJobs: ONLY the slow LLM job types, so draft generation keeps
	//   capacity under a deep lower-priority backlog (2026-07-08 incident).
	const lease = options.onlyRealtimeJobs
		? await claimNextRealtimeOutboxJobLease({ leaseSeconds })
		: await claimNextOutboxJobLease({
				includeJobTypes: options.onlySlowJobs
					? SLOW_OUTBOX_JOB_TYPES
					: undefined,
				leaseSeconds,
			});
	if (!lease) {
		logger.debug("No outbox job available");
		return "idle";
	}
	options.onClaimed?.();

	const { job } = lease;
	const metrics = safeOutboxJobMetrics(job);
	logger.info("Claimed outbox job", {
		event: "outbox.job.claimed",
		...metrics,
		leaseExpiresAt: lease.leaseExpiresAt,
		rateLimitCount: lease.rateLimitCount,
	});

	// Optional safety valve (WORKER_MAX_SEND_JOB_AGE_MS, off by default): do not
	// send messages or start campaign batches long after they were due, e.g.
	// a backlog left by a worker outage. The handler is not run.
	if (
		config.maxSendJobAgeMs !== null &&
		STALE_GUARDED_JOB_TYPES.has(job.jobType)
	) {
		const ageMs = jobAgeAtClaimMs(job, Date.now());
		if (ageMs !== null && ageMs > config.maxSendJobAgeMs) {
			const written = await failOutboxJobLease({
				jobId: job.id,
				leaseToken: lease.leaseToken,
				outcome: "dead_letter",
				errorMessage: `stale_at_claim: due ${ageMs} ms ago, limit WORKER_MAX_SEND_JOB_AGE_MS=${config.maxSendJobAgeMs}`,
			});
			if (written) {
				logger.warn("Outbox job dead-lettered", {
					event: "outbox.job.dead_lettered",
					...metrics,
					reason: "stale_at_claim",
					ageMs,
					maxSendJobAgeMs: config.maxSendJobAgeMs,
				});
			} else {
				logger.warn(
					"Outbox job failure update skipped because the lease was lost",
					{
						event: "outbox.job.lease_lost",
						...metrics,
						outcome: "dead_letter",
					},
				);
			}
			return "processed";
		}
	}

	const heartbeat = startLeaseHeartbeat({
		lease,
		config,
		logger,
		metrics,
		onTick: options.onTick,
	});
	const untrack =
		options.trackInFlight?.({
			jobId: job.id,
			jobType: job.jobType,
			workspaceId: job.workspaceId,
			abandon: heartbeat.stop,
		}) ?? (() => undefined);
	const executionStartedAt = new Date().toISOString();

	try {
		logger.info("Processing outbox job", {
			event: "outbox.job.started",
			...metrics,
		});
		let result: JobRunResult;
		try {
			result = await executeClaimedJob(job);
		} catch (error) {
			heartbeat.stop();
			await recordJobFailure({
				lease,
				error,
				logger,
				config,
				metrics,
				executionDurationMs: safeDurationMs(
					executionStartedAt,
					new Date().toISOString(),
				),
			});
			return "processed";
		}
		heartbeat.stop();

		const executionDurationMs = safeDurationMs(
			executionStartedAt,
			new Date().toISOString(),
		);
		const completedJob = await completeOutboxJobLease({
			jobId: job.id,
			leaseToken: lease.leaseToken,
		});
		if (!completedJob) {
			// Fenced: the lease expired and was re-claimed, or the job was
			// cancelled while it ran. The other owner decides its outcome.
			logger.warn(
				"Outbox job completion skipped because job was no longer running",
				{
					event: "outbox.job.lease_lost",
					...metrics,
					executionDurationMs,
					heartbeatLost: heartbeat.lost,
					summary: result?.summary,
				},
			);
			return "processed";
		}
		logger.info("Completed outbox job execution", {
			event: "outbox.job.completed",
			...metrics,
			executionDurationMs,
			summary: result?.summary,
		});
		return "processed";
	} finally {
		heartbeat.stop();
		untrack();
	}
};

export type WorkerHandle = {
	/** Stop claiming now without waiting for in-flight jobs. */
	readonly stop: () => void;
	/**
	 * Stop claiming, wait up to `graceMs` for in-flight jobs, then stop their
	 * heartbeats so unfinished leases expire and the sweep re-queues them.
	 */
	readonly shutdown: (graceMs: number) => Promise<DrainResult>;
	readonly inFlightCount: () => number;
	readonly queue: JobQueue;
	readonly env: WorkerEnv;
	readonly config: WorkerRuntimeConfig;
};

type LaneName = "realtime" | "general" | "slow";

type LaneState = {
	pollerLoopId: number | null;
	epoch: number;
	readonly parked: Set<() => void>;
};

// Per-loop consecutive-error backoff: a transient DB error must not make every
// loop hammer a struggling database (thundering herd).
const ERROR_BACKOFF_BASE_MS = 1_000;
const ERROR_BACKOFF_MAX_MS = 30_000;
const errorBackoffFor = (consecutiveErrors: number): number =>
	consecutiveErrors <= 0
		? 0
		: Math.min(
				ERROR_BACKOFF_BASE_MS * 2 ** (consecutiveErrors - 1),
				ERROR_BACKOFF_MAX_MS,
			);

// ±20% so loops do not retry in lockstep.
const jitter = (delayMs: number): number =>
	Math.round(delayMs * (0.8 + Math.random() * 0.4));

/**
 * Starts WORKER_DISPATCH_CONCURRENCY dispatch loops.
 *
 * Drain mode (default, WRK-01/WRK-16): a loop claims again immediately after
 * a job. Only an empty claim backs off. Per lane, one idle loop polls with a
 * jittered exponential backoff (idleBackoffMinMs → idleBackoffMaxMs) and the
 * others park. A successful claim wakes the parked loops of that lane so a
 * burst drains at full concurrency. WORKER_DRAIN_ENABLED=false restores the
 * legacy loop that sleeps WORKER_POLL_INTERVAL_MS after every cycle.
 */
export const startWorker = (
	envOverride?: Parameters<typeof parseWorkerEnv>[0],
	options: {
		readonly config?: WorkerRuntimeConfig;
		readonly logger?: Logger;
		readonly onTick?: () => void;
	} = {},
): WorkerHandle => {
	const env = parseWorkerEnv(envOverride);
	const config =
		options.config ?? parseWorkerRuntimeConfig(envOverride ?? process.env);
	const queue = new JobQueue();
	const logger = options.logger ?? createLogger("worker");
	const concurrency = Math.max(1, env.WORKER_DISPATCH_CONCURRENCY);
	// Reserve up to this many loops as a REALTIME LANE. Clamped to < concurrency
	// so unrestricted work still drains.
	const fastLaneReserved = Math.min(
		Math.max(0, env.WORKER_FAST_LANE_RESERVED),
		Math.max(0, concurrency - 1),
	);
	// Reserve up to this many loops as a SLOW LANE (LLM jobs only). Clamped so
	// fast + slow always leave >= 1 unrestricted loop.
	const slowLaneReserved = Math.min(
		Math.max(0, env.WORKER_SLOW_LANE_RESERVED),
		Math.max(0, concurrency - fastLaneReserved - 1),
	);
	logger.info("Worker starting", {
		buildMarker: WORKER_BUILD_MARKER,
		entrypoint: "apps/worker/src/index.ts",
		nodeEnv: env.NODE_ENV,
		outboxObservabilityIntervalMs: env.WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS,
		pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
		dispatchConcurrency: concurrency,
		fastLaneReserved,
		slowLaneReserved,
		drainEnabled: config.drainEnabled,
		idleBackoffMinMs: config.idleBackoffMinMs,
		idleBackoffMaxMs: config.idleBackoffMaxMs,
		leaseMs: config.leaseMs,
		leaseHeartbeatMs: config.leaseHeartbeatMs,
		shutdownGraceMs: config.shutdownGraceMs,
		maxSendJobAgeMs: config.maxSendJobAgeMs,
	});

	let stopping = false;
	const wakers = new Set<() => void>();
	const inFlight = new Set<InFlightJob>();
	const lanes = new Map<LaneName, LaneState>();

	const laneOf = (loopId: number): LaneName =>
		loopId < fastLaneReserved
			? "realtime"
			: loopId >= concurrency - slowLaneReserved
				? "slow"
				: "general";
	const laneState = (lane: LaneName): LaneState => {
		let state = lanes.get(lane);
		if (!state) {
			state = { pollerLoopId: null, epoch: 0, parked: new Set() };
			lanes.set(lane, state);
		}
		return state;
	};

	// Interruptible sleep: shutdown wakes every sleeping or parked loop.
	const sleep = (ms: number) =>
		new Promise<void>((resolve) => {
			if (stopping) {
				resolve();
				return;
			}
			let timer: ReturnType<typeof setTimeout> | undefined;
			const wake = () => {
				if (timer) clearTimeout(timer);
				wakers.delete(wake);
				resolve();
			};
			wakers.add(wake);
			timer = setTimeout(wake, ms);
		});
	const park = (state: LaneState) =>
		new Promise<void>((resolve) => {
			if (stopping) {
				resolve();
				return;
			}
			const wake = () => {
				state.parked.delete(wake);
				wakers.delete(wake);
				resolve();
			};
			state.parked.add(wake);
			wakers.add(wake);
		});
	const nudge = (state: LaneState) => {
		state.epoch += 1;
		for (const wake of [...state.parked]) wake();
	};
	const yieldToEventLoop = () =>
		new Promise<void>((resolve) => setImmediate(resolve));
	const trackInFlight = (job: InFlightJob) => {
		inFlight.add(job);
		return () => {
			inFlight.delete(job);
		};
	};
	const idleBackoffFor = (idleStreak: number) =>
		Math.min(
			config.idleBackoffMaxMs,
			config.idleBackoffMinMs * 2 ** Math.max(idleStreak - 1, 0),
		);

	const runLoop = async (loopId: number) => {
		const lane = laneOf(loopId);
		const state = laneState(lane);
		const cycleOptions: WorkerCycleOptions = {
			onlyRealtimeJobs: lane === "realtime",
			onlySlowJobs: lane === "slow",
			config,
			onTick: options.onTick,
			trackInFlight,
			onClaimed: () => {
				if (state.pollerLoopId === loopId) state.pollerLoopId = null;
				nudge(state);
			},
		};
		let idleStreak = 0;
		let consecutiveErrors = 0;

		// Stagger the first claims a little so N loops do not hit the claim RPC
		// in the same tick (SKIP LOCKED makes contention harmless anyway).
		await sleep(
			(config.drainEnabled ? 0 : env.WORKER_POLL_INTERVAL_MS) + loopId * 25,
		);

		while (!stopping) {
			const epochAtClaim = state.epoch;
			let outcome: WorkerCycleOutcome | "error";
			try {
				outcome = await runWorkerCycle(undefined, logger, env, cycleOptions);
				consecutiveErrors = 0;
			} catch (error) {
				consecutiveErrors += 1;
				outcome = "error";
				// runWorkerCycle records per-job failures itself; a throw here is a
				// claim/complete transport error. Log and keep the loop alive.
				logger.error("Worker cycle threw — continuing loop", {
					err: error,
					loopId,
					consecutiveErrors,
					backoffMs: errorBackoffFor(consecutiveErrors),
				});
			}
			if (stopping) break;

			if (outcome === "error") {
				// No health tick: a worker that cannot claim (DB unreachable, lease
				// RPCs missing because the migration was not applied) must turn
				// /healthz stale instead of looking alive while doing nothing.
				if (state.pollerLoopId === loopId) state.pollerLoopId = null;
				await sleep(jitter(errorBackoffFor(consecutiveErrors)));
				continue;
			}
			options.onTick?.();
			if (!config.drainEnabled) {
				await sleep(env.WORKER_POLL_INTERVAL_MS);
				continue;
			}
			if (outcome === "processed") {
				idleStreak = 0;
				await yieldToEventLoop();
				continue;
			}
			// Empty claim. Work was found by another loop meanwhile: retry now.
			if (state.epoch !== epochAtClaim) continue;
			if (state.pollerLoopId !== null && state.pollerLoopId !== loopId) {
				await park(state);
				continue;
			}
			state.pollerLoopId = loopId;
			idleStreak += 1;
			await sleep(jitter(idleBackoffFor(idleStreak)));
		}
		if (state.pollerLoopId === loopId) state.pollerLoopId = null;
	};

	const loops = Promise.all(
		Array.from({ length: concurrency }, (_, loopId) =>
			runLoop(loopId).catch((error) => {
				logger.error("Worker dispatch loop crashed", { err: error, loopId });
			}),
		),
	);

	const stop = () => {
		if (stopping) return;
		stopping = true;
		for (const wake of [...wakers]) wake();
	};

	const shutdown = async (graceMs: number): Promise<DrainResult> => {
		stop();
		logger.info("Worker stopped claiming; draining in-flight jobs", {
			inFlight: inFlight.size,
			graceMs,
		});
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<"deadline">((resolve) => {
			timer = setTimeout(() => resolve("deadline"), graceMs);
		});
		const result = await Promise.race([
			loops.then(() => "drained" as const),
			deadline,
		]);
		if (timer) clearTimeout(timer);
		if (result === "drained") {
			return { drained: true, inFlight: 0 };
		}
		const remaining = [...inFlight];
		for (const job of remaining) job.abandon();
		logger.warn("Worker shutdown deadline reached with jobs still running", {
			inFlight: remaining.length,
			jobs: remaining.map(({ jobId, jobType, workspaceId }) => ({
				jobId,
				jobType,
				workspaceId,
			})),
		});
		return { drained: false, inFlight: remaining.length };
	};

	return {
		stop,
		shutdown,
		inFlightCount: () => inFlight.size,
		queue,
		env,
		config,
	};
};
