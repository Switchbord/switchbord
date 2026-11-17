/**
 * BORD-1089 graceful shutdown (WRK-06).
 *
 * On SIGTERM/SIGINT: stop schedulers and claiming, wait for in-flight jobs up
 * to WORKER_SHUTDOWN_GRACE_MS, then exit. Jobs still running at the deadline
 * keep their lease (their heartbeats stop) and the process exits right after,
 * so the lease expires and the sweep re-queues them; nothing is released
 * early. If such a handler still finishes before exit, its outcome write is
 * fenced by the lease token, so it is never recorded twice. A job cut off
 * mid-run is executed again after expiry (at-least-once). Re-entrant: later
 * signals are logged and ignored.
 */
import type { Logger } from "@repo/observability";

export type DrainResult = {
	readonly drained: boolean;
	readonly inFlight: number;
};

export type GracefulShutdownDeps = {
	readonly logger: Pick<Logger, "info" | "warn" | "error">;
	readonly graceMs: number;
	readonly stopSchedulers: () => void;
	readonly drainWorker: (graceMs: number) => Promise<DrainResult>;
	/** Close the health server, flush Sentry. Must not throw. */
	readonly beforeExit?: () => Promise<void>;
	readonly exit: (code: number) => void;
};

const SAFETY_MARGIN_MS = 5_000;

export const createGracefulShutdown = (deps: GracefulShutdownDeps) => {
	let started: Promise<void> | null = null;

	const run = async (reason: string, exitCode: number) => {
		deps.logger.info("Worker shutdown requested", {
			reason,
			graceMs: deps.graceMs,
		});
		try {
			deps.stopSchedulers();
		} catch (error) {
			deps.logger.error("Stopping worker schedulers failed", { err: error });
		}

		let result: DrainResult = { drained: false, inFlight: -1 };
		try {
			let safetyTimer: ReturnType<typeof setTimeout> | undefined;
			const safety = new Promise<DrainResult>((resolve) => {
				safetyTimer = setTimeout(
					() => resolve({ drained: false, inFlight: -1 }),
					deps.graceMs + SAFETY_MARGIN_MS,
				);
			});
			result = await Promise.race([deps.drainWorker(deps.graceMs), safety]);
			clearTimeout(safetyTimer);
		} catch (error) {
			deps.logger.error("Worker drain failed", { err: error });
		}

		if (result.drained) {
			deps.logger.info("Worker drained; exiting", { reason, exitCode });
		} else {
			deps.logger.warn(
				"Worker shutdown grace period elapsed; leaving in-flight jobs for lease expiry",
				{ reason, exitCode, inFlight: result.inFlight, graceMs: deps.graceMs },
			);
		}

		try {
			await deps.beforeExit?.();
		} catch (error) {
			deps.logger.error("Worker pre-exit cleanup failed", { err: error });
		}
		deps.exit(exitCode);
	};

	return (reason: string, exitCode = 0): Promise<void> => {
		if (started) {
			deps.logger.warn("Worker shutdown already in progress", { reason });
			return started;
		}
		started = run(reason, exitCode);
		return started;
	};
};
