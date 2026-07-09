import type { Logger } from "@repo/observability";

export interface RealtimeWakeupSchedulerOptions {
	readonly logger: Pick<Logger, "debug" | "error">;
	readonly runCycle: () => Promise<void>;
	readonly setTimer?: (
		callback: () => void,
		ms: number,
	) => ReturnType<typeof setTimeout>;
}

export interface RealtimeWakeupScheduler {
	readonly requestWakeup: () => void;
	readonly isRunning: () => boolean;
	readonly isQueued: () => boolean;
}

/**
 * Coalesces Supabase Realtime INSERT notifications into at most one extra worker
 * cycle at a time.
 *
 * The normal polling worker owns correctness and lane/concurrency limits. Realtime
 * is only a latency hint. Running one fire-and-forget claim per INSERT bypasses
 * those limits during webhook/campaign storms and can create far more running
 * jobs than WORKER_DISPATCH_CONCURRENCY, so this scheduler collapses a burst of
 * notifications into one running cycle plus one queued follow-up.
 */
export const createRealtimeWakeupScheduler = ({
	logger,
	runCycle,
	setTimer = (callback, ms) => setTimeout(callback, ms),
}: RealtimeWakeupSchedulerOptions): RealtimeWakeupScheduler => {
	let running = false;
	let queued = false;
	let scheduled = false;

	const runQueuedCycle = () => {
		if (running || !queued) {
			return;
		}

		queued = false;
		running = true;
		void runCycle()
			.catch((err) => {
				logger.error("Realtime-triggered worker cycle failed", { err });
			})
			.finally(() => {
				running = false;
				if (queued) {
					logger.debug(
						"Realtime wakeup burst coalesced; running one follow-up cycle",
					);
					setTimer(runQueuedCycle, 0);
				}
			});
	};

	const requestWakeup = () => {
		queued = true;
		if (running || scheduled) {
			return;
		}

		scheduled = true;
		setTimer(() => {
			scheduled = false;
			runQueuedCycle();
		}, 0);
	};

	return {
		requestWakeup,
		isRunning: () => running,
		isQueued: () => queued,
	};
};
