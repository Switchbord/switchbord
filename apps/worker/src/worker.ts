import "./load-env";
import {
	claimNextOutboxJob,
	completeOutboxJob,
	executeOutboxJob,
	failOutboxJob,
	rateLimitOutboxJob,
} from "@repo/database";
import { JobQueue, parseWorkerEnv } from "@repo/domain";
import { createLogger } from "@repo/observability";

// Worker build marker — bumped to force Railway redeploy when shared
// packages (packages/database, packages/whatsapp, etc.) change code the
// worker depends on. Railway only watches apps/worker/** by default, so
// package-only PRs (e.g. BORD-342 inbound-media pipeline) otherwise
// ship to apps/api + apps/app via Vercel but leave the worker stale.
// When bumping, also ensure railway.worker.json watchPatterns cover the
// relevant packages.
const WORKER_BUILD_MARKER = "fix-realtime-broadcast-conversationid" as const;

export const runWorkerCycle = async (
	queue?: JobQueue,
	logger = createLogger("worker-cycle"),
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

	const job = await claimNextOutboxJob();
	if (!job) {
		logger.debug("No outbox job available");
		return;
	}

	try {
		logger.info("Processing outbox job", {
			jobId: job.id,
			jobType: job.jobType,
		});
		const result = await executeOutboxJob(job.id);
		logger.info("Completed outbox job execution", {
			jobId: job.id,
			jobType: job.jobType,
			summary: result?.summary,
		});
		await completeOutboxJob(job.id);
	} catch (error) {
		logger.error("Outbox job failed", { err: error, jobId: job.id });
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
				jobId: job.id,
				code: metaRateLimitCode,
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
				jobId: job.id,
				attemptCount,
				maxAttempts,
				delayMs,
				retryAt,
			});
			await failOutboxJob(job.id, errorMessage, retryAt);
		} else {
			logger.warn("Job exhausted all attempts, marking as permanently failed", {
				jobId: job.id,
				attemptCount,
				maxAttempts,
			});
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
	logger.info("Worker starting", { buildMarker: WORKER_BUILD_MARKER });
	let stopped = false;
	let currentTimeout: ReturnType<typeof setTimeout> | null = null;

	const scheduleNextCycle = async () => {
		if (stopped) {
			return;
		}

		await runWorkerCycle(undefined, logger);

		if (!stopped) {
			currentTimeout = setTimeout(() => {
				void scheduleNextCycle();
			}, env.WORKER_POLL_INTERVAL_MS);
		}
	};

	currentTimeout = setTimeout(() => {
		void scheduleNextCycle();
	}, env.WORKER_POLL_INTERVAL_MS);

	return {
		stop: () => {
			stopped = true;
			if (currentTimeout !== null) {
				clearTimeout(currentTimeout);
				currentTimeout = null;
			}
		},
		queue,
		env,
	};
};

if (import.meta.main) {
	startWorker();
}
