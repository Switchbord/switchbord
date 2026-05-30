import "./load-env";
// Initialize Sentry as early as possible (right after env is loaded) so the
// global error handlers below are registered before any job runs and the
// @sentry/node integrations are active for the worker's lifetime.
import { initWorkerSentry, Sentry } from "./sentry";

initWorkerSentry();

import { createAdminClient } from "@repo/database";
import { createLogger } from "@repo/observability";
import { runAutoArchiveSweep } from "./jobs/auto-archive-sweep";
import { runStaleOutboxLeaseSweep } from "./jobs/stale-lease-sweep";
import { processScheduledCampaigns } from "./processors/campaign-scheduler";
import { runWorkerCycle, startWorker } from "./worker";

const logger = createLogger("worker-index");

const CAMPAIGN_SCHEDULER_INTERVAL_MS = 60_000; // 60 seconds
const AUTO_ARCHIVE_SWEEP_INTERVAL_MS = 15 * 60_000; // 15 minutes
// BORD-617: any job stuck in 'running' for >10 min has lost its worker; check
// every 5 min so a crashed worker's jobs are back in flight within ~15 min worst
// case (10-min lease + 5-min sweep cadence).
const STALE_LEASE_SWEEP_INTERVAL_MS = 5 * 60_000;
const STALE_LEASE_MAX_AGE_MINUTES = 10;

let schedulerInterval: ReturnType<typeof setInterval> | null = null;
let autoArchiveInterval: ReturnType<typeof setInterval> | null = null;
let staleLeaseInterval: ReturnType<typeof setInterval> | null = null;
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
				Sentry.captureMessage(`Realtime outbox job listener ${status}`, {
					level: "warning",
					extra: { status },
				});
			}
		});

	return supabase;
};

let realtimeClient: ReturnType<typeof createAdminClient> | null = null;
let shuttingDown = false;

const gracefulShutdown = async (signal: string) => {
	// Re-entrancy guard: SIGTERM/SIGINT plus a crash handler can all fire close
	// together. Only the first caller runs the teardown; the rest are no-ops.
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;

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

	if (staleLeaseInterval !== null) {
		clearInterval(staleLeaseInterval);
		staleLeaseInterval = null;
		logger.info("Stale outbox-lease sweep stopped");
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

	// Flush buffered Sentry events before the process exits — Sentry batches
	// events, and a bare process.exit(0) would drop anything still in the queue.
	await Sentry.flush(2000);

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

// BORD-617: Start the stale outbox-lease sweep (every 5 minutes). Releases
// jobs whose worker died mid-execution so they don't sit in 'running' forever.
void runStaleOutboxLeaseSweep(adminForSweep, {
	maxAgeMinutes: STALE_LEASE_MAX_AGE_MINUTES,
}).catch((err) => {
	logger.error("Initial stale outbox-lease sweep failed", { err });
});
staleLeaseInterval = setInterval(() => {
	void runStaleOutboxLeaseSweep(adminForSweep, {
		maxAgeMinutes: STALE_LEASE_MAX_AGE_MINUTES,
	}).catch((err) => {
		logger.error("Stale outbox-lease sweep tick failed", { err });
	});
}, STALE_LEASE_SWEEP_INTERVAL_MS);
logger.info("Stale outbox-lease sweep started", {
	intervalMs: STALE_LEASE_SWEEP_INTERVAL_MS,
	maxAgeMinutes: STALE_LEASE_MAX_AGE_MINUTES,
});

// Global crash handlers — without these, an error thrown outside any try/catch
// kills the process silently from Sentry's perspective. Capture the error, then
// hand off to gracefulShutdown which flushes Sentry and releases handles. The
// lease sweep returns any in-flight jobs to the queue once this process is gone.
process.on("uncaughtException", (error) => {
	logger.error("Uncaught exception", { err: error });
	Sentry.captureException(error);
	void gracefulShutdown("uncaughtException");
});

process.on("unhandledRejection", (reason) => {
	logger.error("Unhandled rejection", { reason });
	Sentry.captureException(
		reason instanceof Error ? reason : new Error(String(reason)),
	);
	void gracefulShutdown("unhandledRejection");
});

// Graceful shutdown handlers
process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
