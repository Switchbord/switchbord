import "./load-env";
// Initialize Sentry as early as possible (right after env is loaded) so the
// global error handlers below are registered before any job runs and the
// @sentry/node integrations are active for the worker's lifetime.
import { initWorkerSentry, Sentry } from "./sentry";

initWorkerSentry();

import {
	createAdminClient,
	isRealtimeRelayEnabled,
	resolveRealtimeSweepIntervalMs,
	runRealtimeRelaySweepTick,
} from "@repo/database";
import { createLogger } from "@repo/observability";
import { createWorkerHealth, startHealthServer } from "./health";
import { runAutoArchiveSweep } from "./jobs/auto-archive-sweep";
import {
	createReplyTriageSweep,
	resolveReplyTriageSweepIntervalMs,
} from "./jobs/reply-triage-sweep";
import { runStaleOutboxLeaseSweep } from "./jobs/stale-lease-sweep";
import { processScheduledCampaigns } from "./processors/campaign-scheduler";
import { createGracefulShutdown } from "./shutdown";
import { startWorker, type WorkerHandle } from "./worker";
import { parseWorkerRuntimeConfig } from "./worker-config";

const logger = createLogger("worker-index");
const config = parseWorkerRuntimeConfig();

const CAMPAIGN_SCHEDULER_INTERVAL_MS = 60_000; // 60 seconds
const AUTO_ARCHIVE_SWEEP_INTERVAL_MS = 15 * 60_000; // 15 minutes
// Rows claimed by the legacy pickers (no lease) keep the BORD-617 rule:
// running for longer than this means the worker is gone.
const LEGACY_LEASE_MAX_AGE_MINUTES = 10;

const intervals = new Set<ReturnType<typeof setInterval>>();
let workerHandle: WorkerHandle | null = null;

const every = (
	intervalMs: number,
	task: () => Promise<unknown>,
	name: string,
) => {
	void task().catch((err) => {
		logger.error(`Initial ${name} failed`, { err });
	});
	intervals.add(
		setInterval(() => {
			void task().catch((err) => {
				logger.error(`${name} tick failed`, { err });
			});
		}, intervalMs),
	);
	logger.info(`${name} started`, { intervalMs });
};

const health = createWorkerHealth({
	staleMs: config.healthStaleMs,
	inFlightJobs: () => workerHandle?.inFlightCount() ?? 0,
});
const healthServerPromise = startHealthServer({
	port: config.healthPort,
	health,
	logger,
});

// Outbox dispatch loops: drain while work exists, back off only when idle.
// (The Supabase Realtime wakeup was removed in BORD-1089: it took down
// webhook ingest once (BORD-835) and the drain loop no longer needs it.)
workerHandle = startWorker(undefined, { config, onTick: health.tick });

const adminForSweep = createAdminClient();
every(
	CAMPAIGN_SCHEDULER_INTERVAL_MS,
	processScheduledCampaigns,
	"Campaign scheduler",
);
every(
	AUTO_ARCHIVE_SWEEP_INTERVAL_MS,
	() => runAutoArchiveSweep(adminForSweep),
	"Auto-archive sweep",
);
// BORD-617/BORD-1089: re-queue jobs whose lease expired (crashed worker,
// shutdown deadline). Exhausted ones are dead-lettered.
every(
	config.leaseSweepIntervalMs,
	() =>
		runStaleOutboxLeaseSweep(adminForSweep, {
			maxAgeMinutes: LEGACY_LEASE_MAX_AGE_MINUTES,
		}),
	"Outbox lease sweep",
);
// AI "needs a reply" triage (Settings → Inbox). Idle (one small settings
// read per tick) until a workspace turns it on or while its migration is missing.
every(
	resolveReplyTriageSweepIntervalMs(),
	createReplyTriageSweep({ admin: adminForSweep }),
	"Reply triage sweep",
);
// BORD-1102 (ADR RT §4.4): AppSync realtime relay safety sweep (+ hourly
// prune), only when REALTIME_BACKEND is `appsync` or `both`.
if (isRealtimeRelayEnabled()) {
	every(
		resolveRealtimeSweepIntervalMs(),
		() => runRealtimeRelaySweepTick(adminForSweep),
		"Realtime relay sweep",
	);
}

// BORD-1110 (ADR Q §3.5): WORKER_INGEST=sqs also consumes the SQS ingest queue.
// Off (the default) imports nothing more: no consumer, no AWS SDK, no client.
// The consumer's drain joins workerHandle.shutdown, so the shutdown below waits
// for the dispatch loops and the in-flight ingests in the same grace period.
workerHandle = await (await import("./ingest/start")).withIngestConsumer(
	workerHandle,
	{ logger },
);

const shutdown = createGracefulShutdown({
	logger,
	graceMs: config.shutdownGraceMs,
	stopSchedulers: () => {
		health.setShuttingDown();
		for (const interval of intervals) clearInterval(interval);
		intervals.clear();
	},
	drainWorker: (graceMs) =>
		workerHandle?.shutdown(graceMs) ??
		Promise.resolve({ drained: true, inFlight: 0 }),
	beforeExit: async () => {
		await (await healthServerPromise).close();
		// Flush buffered Sentry events before exit; a bare process.exit would
		// drop anything still queued.
		await Sentry.flush(2000);
	},
	exit: (code) => process.exit(code),
});

// An uncaught exception may leave the process in an unknown state: drain what
// can finish, then exit non-zero so the orchestrator replaces the task.
process.on("uncaughtException", (error) => {
	logger.error("Uncaught exception", { err: error });
	Sentry.captureException(error);
	void shutdown("uncaughtException", 1);
});

// A stray rejected promise must not take down every dispatch loop (WRK-06):
// report it and keep running.
process.on("unhandledRejection", (reason) => {
	logger.error("Unhandled rejection", { reason });
	Sentry.captureException(
		reason instanceof Error ? reason : new Error(String(reason)),
	);
});

// ECS sends SIGTERM on deploy/scale-in and SIGKILL after stopTimeout; keep
// WORKER_SHUTDOWN_GRACE_MS below that.
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
