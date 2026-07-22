import "./load-env";
import {
	claimNextOutboxJob,
	claimNextRealtimeOutboxJob,
	completeOutboxJob,
	createAdminClient,
	executeOutboxJob,
	failOutboxJob,
	getOutboxBacklogSnapshot,
	rateLimitOutboxJob,
} from "@repo/database";
import { JobQueue, parseWorkerEnv, type WorkerEnv } from "@repo/domain";
import { createLogger } from "@repo/observability";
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
import { Sentry } from "./sentry";

// Worker build marker — bumped to force Railway redeploy when shared
// packages (packages/database, packages/whatsapp, etc.) change code the
// worker depends on. Railway watches packages/**, but keeping this marker
// visible in startup logs makes it easy to prove which worker build is live.
const WORKER_BUILD_MARKER = "realtime-lane-campaign-guard-v018131" as const;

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

const maybeLogBacklogSnapshot = async (
	logger: ReturnType<typeof createLogger>,
	env: WorkerEnv,
) => {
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

export const runWorkerCycle = async (
	queue?: JobQueue,
	logger = createLogger("worker-cycle"),
	env = parseWorkerEnv(),
	options?: {
		readonly onlyRealtimeJobs?: boolean;
		readonly onlySlowJobs?: boolean;
	},
) => {
	if (queue) {
		const job = queue.dequeue();
		if (!job) {
			logger.debug("No in-memory job available");
			return;
		}

		try {
			logger.info("Processing in-memory job", { jobId: job.id });
			await Promise.resolve();
			queue.markProcessed(job);
		} catch (error) {
			logger.error("In-memory job failed", { err: error, jobId: job.id });
			queue.markFailed(job);
		}

		return;
	}

	await maybeLogBacklogSnapshot(logger, env);

	// Lane reservation (see SLOW_OUTBOX_JOB_TYPES):
	// • onlyRealtimeJobs (realtime lane): claim actual inbound/user-preference
	//   webhooks and customer-visible outbound work (including non-campaign
	//   transactional templates). This excludes BOTH slow LLM work and high-volume
	//   campaign/status traffic, so priority mistakes cannot starve customer-visible
	//   work (2026-07-21 incident).
	// • onlySlowJobs (slow lane): claim ONLY the slow LLM job types, so draft
	//   generation always has capacity when a deep lower-priority dispatch
	//   backlog would otherwise monopolize every unrestricted loop via the
	//   strict (priority ASC, scheduled_at ASC) picker (2026-07-08 incident).
	const job = options?.onlyRealtimeJobs
		? await claimNextRealtimeOutboxJob()
		: await claimNextOutboxJob(
				undefined,
				undefined,
				options?.onlySlowJobs ? SLOW_OUTBOX_JOB_TYPES : undefined,
			);
	if (!job) {
		logger.debug("No outbox job available");
		return;
	}

	const jobMetrics = safeOutboxJobMetrics(job);
	const executionStartedAt = new Date().toISOString();

	try {
		logger.info("Processing outbox job", jobMetrics);
		let result: { readonly jobType: string; readonly summary: string } | null;
		if (job.jobType === "agent.run") {
			result = await runResponseAiAgentJob({
				admin: createAdminClient(),
				job,
				payload: parseResponseAiAgentJobPayload(job.payload),
			});
		} else if (job.jobType === "campaign.responder.draft") {
			result = await runCampaignResponderDraftJob({
				admin: createAdminClient(),
				job,
				payload: parseCampaignResponderDraftJobPayload(job.payload),
			});
		} else if (job.jobType === "connector.draft_run") {
			result = await runConnectorDraftRunJob({
				admin: createAdminClient(),
				job,
				payload: parseConnectorDraftRunJobPayload(job.payload),
			});
		} else if (job.jobType === "connector.proactive_draft") {
			result = await runProactiveDraftJob({
				admin: createAdminClient(),
				job,
			});
		} else {
			result = await executeOutboxJob(job.id);
		}
		const executionDurationMs = safeDurationMs(
			executionStartedAt,
			new Date().toISOString(),
		);
		const completedJob = await completeOutboxJob(job.id);
		if (!completedJob) {
			logger.warn(
				"Outbox job completion skipped because job was no longer running",
				{
					...jobMetrics,
					executionDurationMs,
					summary: result?.summary,
				},
			);
			return;
		}
		logger.info("Completed outbox job execution", {
			...jobMetrics,
			executionDurationMs,
			summary: result?.summary,
		});
	} catch (error) {
		const executionDurationMs = safeDurationMs(
			executionStartedAt,
			new Date().toISOString(),
		);
		logger.error("Outbox job failed", {
			...jobMetrics,
			err: error,
			executionDurationMs,
		});
		const errorMessage =
			error instanceof Error ? error.message : "Unknown worker failure";

		// BORD-291: Handle Meta rate-limit errors with dedicated backoff windows
		const metaRateLimitCode =
			error instanceof Error &&
			"metaRateLimitCode" in error &&
			typeof (error as Error & { metaRateLimitCode: number })
				.metaRateLimitCode === "number"
				? (error as Error & { metaRateLimitCode: number }).metaRateLimitCode
				: null;

		if (metaRateLimitCode !== null) {
			// 131056 = per-phone rate limit → retry after 1 min
			// 131042 = re-queue window exhaustion → retry after 5 min
			const delayMs = metaRateLimitCode === 131042 ? 5 * 60_000 : 60_000;
			const retryAfter = new Date(Date.now() + delayMs).toISOString();
			logger.info("[RATE_LIMIT] Scheduling rate-limited job for retry", {
				...jobMetrics,
				code: metaRateLimitCode,
				executionDurationMs,
				retryAfter,
			});
			await rateLimitOutboxJob(job.id, retryAfter);
			return;
		}

		const attemptCount = job.attemptCount ?? 1;
		const maxAttempts = job.maxAttempts ?? 10;
		if (attemptCount < maxAttempts) {
			const delayMs = Math.min(
				30 * 1000 * 2 ** (attemptCount - 1),
				30 * 60 * 1000,
			);
			const retryAt = new Date(Date.now() + delayMs).toISOString();
			logger.info("Scheduling job retry with backoff", {
				...jobMetrics,
				attemptCount,
				maxAttempts,
				delayMs,
				executionDurationMs,
				retryAt,
			});
			await failOutboxJob(job.id, errorMessage, retryAt);
		} else {
			logger.warn("Job exhausted all attempts, marking as permanently failed", {
				...jobMetrics,
				attemptCount,
				maxAttempts,
				executionDurationMs,
			});
			// Permanently-failed jobs are real incidents (a message/campaign action
			// never delivered) — surface to Sentry with full job context. Retries
			// above this branch are NOT captured, to avoid noise from transient
			// failures that ultimately succeed.
			Sentry.captureException(
				error instanceof Error ? error : new Error(errorMessage),
				{
					extra: {
						...jobMetrics,
						executionDurationMs,
						attemptCount,
						maxAttempts,
					},
					tags: { jobType: job.jobType, workspaceId: job.workspaceId },
				},
			);
			await failOutboxJob(job.id, errorMessage);
		}
	}
};

export const startWorker = (
	envOverride?: Parameters<typeof parseWorkerEnv>[0],
) => {
	const env = parseWorkerEnv(envOverride);
	const queue = new JobQueue();
	const logger = createLogger("worker");
	const concurrency = Math.max(1, env.WORKER_DISPATCH_CONCURRENCY);
	// Reserve up to this many loops as a REALTIME LANE that claims only actual
	// inbound/user-preference webhooks and customer-visible outbound work, including
	// non-campaign transactional templates. This protects customer-visible capacity
	// from slow LLM work and campaign/status floods. Clamped to < concurrency so
	// unrestricted work still drains.
	const fastLaneReserved = Math.min(
		Math.max(0, env.WORKER_FAST_LANE_RESERVED),
		Math.max(0, concurrency - 1),
	);
	// Reserve up to this many loops as a SLOW LANE that claims ONLY slow LLM jobs,
	// guaranteeing draft-generation capacity when a deep lower-priority dispatch
	// backlog would otherwise starve the higher-numbered draft priority tier
	// (2026-07-08 incident). Clamped so fast + slow always leave >= 1 unrestricted
	// loop that can claim anything.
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
	});
	let stopped = false;
	const timeouts = new Set<ReturnType<typeof setTimeout>>();

	// Per-loop consecutive-error backoff. When a cycle throws (typically a
	// transient DB connection error on claimNextOutboxJob), we don't want all
	// 30 loops retrying at 1s intervals — that creates a thundering herd that
	// exhausts the connection pool and crashes the process. Instead, each loop
	// backs off exponentially on consecutive errors and resets on success.
	const ERROR_BACKOFF_BASE_MS = 1_000;
	const ERROR_BACKOFF_MAX_MS = 30_000;
	const errorBackoffFor = (consecutiveErrors: number): number =>
		consecutiveErrors <= 0
			? 0
			: Math.min(
					ERROR_BACKOFF_BASE_MS * 2 ** (consecutiveErrors - 1),
					ERROR_BACKOFF_MAX_MS,
				);

	const scheduleNextCycle = async (loopId: number) => {
		if (stopped) {
			return;
		}

		let consecutiveErrors = 0;

		const runOnce = async () => {
			if (stopped) {
				return;
			}

			try {
				// Lane assignment: the first `fastLaneReserved` loops claim REALTIME jobs
				// only; the LAST `slowLaneReserved` loops claim SLOW LLM jobs only;
				// the middle loops claim anything. This bounds slow-job occupancy at
				// (concurrency - fastLaneReserved) while guaranteeing
				// `slowLaneReserved` loops of draft capacity under any backlog shape.
				await runWorkerCycle(undefined, logger, env, {
					onlyRealtimeJobs: loopId < fastLaneReserved,
					onlySlowJobs: loopId >= concurrency - slowLaneReserved,
				});
				consecutiveErrors = 0;
			} catch (error) {
				consecutiveErrors += 1;
				// runWorkerCycle is meant to swallow per-job errors via failOutboxJob,
				// but a thrown error here would silently kill the loop. Log + continue
				// with exponential backoff so a transient DB error doesn't cause 30
				// loops to hammer a struggling DB at 1s intervals.
				logger.error("Worker cycle threw — continuing loop", {
					err: error,
					loopId,
					consecutiveErrors,
					backoffMs: errorBackoffFor(consecutiveErrors),
				});
			}

			if (!stopped) {
				const delay =
					consecutiveErrors > 0
						? errorBackoffFor(consecutiveErrors)
						: env.WORKER_POLL_INTERVAL_MS;
				// Jitter the backoff by ±20% so 30 loops don't all retry in lockstep
				// after the same transient error clears.
				const jitter =
					consecutiveErrors > 0
						? Math.round(delay * (0.8 + Math.random() * 0.4))
						: delay;
				const handle = setTimeout(() => {
					timeouts.delete(handle);
					void runOnce();
				}, jitter);
				timeouts.add(handle);
			}
		};

		void runOnce();
	};

	for (let loopId = 0; loopId < concurrency; loopId++) {
		// Stagger the initial start by a few ms so N parallel loops don't all
		// hit claim_next_outbox_job in the same tick. The DB function uses
		// SKIP LOCKED so contention is harmless, but staggering reduces the
		// chance that all loops fail-fast on the same transient DB error.
		const initialDelay = env.WORKER_POLL_INTERVAL_MS + loopId * 25;
		const handle = setTimeout(() => {
			timeouts.delete(handle);
			void scheduleNextCycle(loopId);
		}, initialDelay);
		timeouts.add(handle);
	}

	return {
		stop: () => {
			stopped = true;
			for (const handle of timeouts) {
				clearTimeout(handle);
			}
			timeouts.clear();
		},
		queue,
		env,
	};
};
