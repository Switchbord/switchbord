import "./load-env";
import { createLogger } from "@repo/observability";
import { processScheduledCampaigns } from "./processors/campaign-scheduler";
import { startWorker } from "./worker";

const logger = createLogger("worker-index");

const CAMPAIGN_SCHEDULER_INTERVAL_MS = 60_000; // 60 seconds

let schedulerInterval: ReturnType<typeof setInterval> | null = null;
let workerHandle: ReturnType<typeof startWorker> | null = null;

const startCampaignScheduler = () => {
	// Immediate check on startup
	logger.info("Running initial campaign scheduler check");
	void processScheduledCampaigns().catch((error) => {
		logger.error("Initial campaign scheduler check failed", { err: error });
	});

	// Schedule periodic checks
	schedulerInterval = setInterval(() => {
		void processScheduledCampaigns().catch((error) => {
			logger.error("Campaign scheduler tick failed", { err: error });
		});
	}, CAMPAIGN_SCHEDULER_INTERVAL_MS);

	logger.info("Campaign scheduler started", {
		intervalMs: CAMPAIGN_SCHEDULER_INTERVAL_MS,
	});
};

const gracefulShutdown = (signal: string) => {
	logger.info(`Received ${signal}, shutting down gracefully`);

	if (schedulerInterval !== null) {
		clearInterval(schedulerInterval);
		schedulerInterval = null;
		logger.info("Campaign scheduler stopped");
	}

	if (workerHandle !== null) {
		workerHandle.stop();
		workerHandle = null;
		logger.info("Worker stopped");
	}

	process.exit(0);
};

// Start the outbox job worker
workerHandle = startWorker();

// Start the campaign scheduler
startCampaignScheduler();

// Graceful shutdown handlers
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
