import "./load-env";
import {
	claimNextOutboxJob,
	completeOutboxJob,
	executeOutboxJob,
	failOutboxJob,
} from "@repo/database";
import { JobQueue, parseWorkerEnv } from "@repo/domain";
import { createLogger } from "@repo/observability";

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
		await failOutboxJob(
			job.id,
			error instanceof Error ? error.message : "Unknown worker failure",
		);
	}
};

export const startWorker = (
	envOverride?: Parameters<typeof parseWorkerEnv>[0],
) => {
	const env = parseWorkerEnv(envOverride);
	const queue = new JobQueue();
	const logger = createLogger("worker");

	const handle = setInterval(() => {
		void runWorkerCycle(undefined, logger);
	}, env.WORKER_POLL_INTERVAL_MS);

	return {
		stop: () => clearInterval(handle),
		queue,
		env,
	};
};

if (import.meta.main) {
	startWorker();
}
