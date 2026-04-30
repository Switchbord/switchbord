import "./load-env";
import { createAdminClient } from "@repo/database";
import { createLogger } from "@repo/observability";
import { runAutoArchiveSweep } from "./jobs/auto-archive-sweep";
import { processScheduledCampaigns } from "./processors/campaign-scheduler";
import { runWorkerCycle, startWorker } from "./worker";

const logger = createLogger("worker-index");

const CAMPAIGN_SCHEDULER_INTERVAL_MS = 60_000; // 60 seconds
const AUTO_ARCHIVE_SWEEP_INTERVAL_MS = 15 * 60_000; // 15 minutes

let schedulerInterval: ReturnType<typeof setInterval> | null = null;
let autoArchiveInterval: ReturnType<typeof setInterval> | null = null;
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

/**
 * Start a Supabase Realtime postgres_changes listener that fires an immediate
 * worker cycle whenever a new outbox_jobs row with status='pending' is
 * inserted.  This makes job pickup near-instant instead of waiting for the
 * next polling tick (now 1 s, down from 5 s).
 *
 * The polling loop in startWorker() is kept as a reliability fallback for
 * cases where the Realtime connection is temporarily unavailable or an event
 * is missed during a reconnect.
 *
 * Returns the Supabase client so the caller can clean up on shutdown.
 */
const startRealtimeJobListener = (env = workerHandle?.env) => {
	const supabase = createAdminClient();

	supabase
		.channel("outbox-job-watcher")
		.on(
			// biome-ignore lint/suspicious/noExplicitAny: postgres_changes payload type is not fully generic in older type stubs
			"postgres_changes" as any,
			{
				event: "INSERT",
				schema: "public",
				table: "outbox_jobs",
				filter: "status=eq.pending",
			},
			() => {
				// New pending job inserted — trigger an immediate processing cycle
				// instead of waiting for the next poll tick.
				logger.debug(
					"Realtime: new pending outbox_job detected, running immediate worker cycle",
				);
				void runWorkerCycle(undefined, logger, env).catch((err) => {
					logger.error("Realtime-triggered worker cycle failed", { err });
				});
			},
		)
		.subscribe((status) => {
			if (status === "SUBSCRIBED") {
				logger.info(
					"Realtime outbox job listener subscribed (postgres_changes on outbox_jobs)",
				);
			} else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
				logger.warn("Realtime outbox job listener error/timeout", { status });
			}
		});

	return supabase;
};

let realtimeClient: ReturnType<typeof createAdminClient> | null = null;

const gracefulShutdown = (signal: string) => {
	logger.info(`Received ${signal}, shutting down gracefully`);

	if (schedulerInterval !== null) {
		clearInterval(schedulerInterval);
		schedulerInterval = null;
		logger.info("Campaign scheduler stopped");
	}

	if (autoArchiveInterval !== null) {
		clearInterval(autoArchiveInterval);
		autoArchiveInterval = null;
		logger.info("Auto-archive sweep stopped");
	}

	if (workerHandle !== null) {
		workerHandle.stop();
		workerHandle = null;
		logger.info("Worker stopped");
	}

	if (realtimeClient !== null) {
		void realtimeClient.removeAllChannels();
		realtimeClient = null;
		logger.info("Realtime job listener stopped");
	}

	process.exit(0);
};

// Start the outbox job worker (polling fallback, 1 s interval)
workerHandle = startWorker();

// Start the event-driven Realtime listener for immediate job pickup
realtimeClient = startRealtimeJobListener(workerHandle.env);

// Start the campaign scheduler
startCampaignScheduler();

// Start the auto-archive sweep (every 15 minutes)
const adminForSweep = createAdminClient();
void runAutoArchiveSweep(adminForSweep).catch((err) => {
	logger.error("Initial auto-archive sweep failed", { err });
});
autoArchiveInterval = setInterval(() => {
	void runAutoArchiveSweep(adminForSweep).catch((err) => {
		logger.error("Auto-archive sweep tick failed", { err });
	});
}, AUTO_ARCHIVE_SWEEP_INTERVAL_MS);
logger.info("Auto-archive sweep started", {
	intervalMs: AUTO_ARCHIVE_SWEEP_INTERVAL_MS,
});

// Graceful shutdown handlers
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
