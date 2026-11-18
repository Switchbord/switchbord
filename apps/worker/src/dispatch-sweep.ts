/**
 * BORD-1091 (ADR Q §3.3): next-due safety sweep for WORKER_DISPATCH=sqs.
 *
 * In sqs mode idle loops are parked and only doorbells wake them, so jobs that
 * ring no doorbell still need a wake-up: future `scheduled_at`, rate-limit
 * `retry_after`, retries, leases re-queued by the lease sweep, enqueues from
 * producers without a doorbell, doorbells lost to an SQS error. This sweep
 * covers them without claiming:
 *
 * - every WORKER_SWEEP_INTERVAL_MS (and once at startup) it probes the next due
 *   instant (`getNextOutboxDueAt`: two indexed PostgREST reads, no claim);
 * - due now → wake one parked loop per worker lane;
 * - due within the interval → arm the one-shot timer for that instant;
 * - the worker also arms the timer when it writes a retry or a rate limit
 *   (`retryAt` is known), so backoffs are honoured to the second.
 *
 * Only one timer is ever armed. It is replaced only by an earlier instant;
 * later instants inside the interval wait in a short queue and the timer is
 * re-armed for the next one after it fires (instants within 250 ms coalesce).
 * A successful probe is a health tick. At the default 60 s: 60 probes/h
 * (120 reads/h) and 0 claims while idle.
 */
import type { Logger } from "@repo/observability";

export type DispatchSweepOptions = {
	readonly intervalMs: number;
	/** Earliest due instant (ISO) of a pending / rate-limited job, or null. */
	readonly probe: () => Promise<string | null>;
	/** Wake one parked loop per worker lane. */
	readonly wakeAll: () => void;
	readonly onTick?: () => void;
	readonly logger: Logger;
};

export type DispatchSweep = {
	/** Arms the one-shot timer for a due instant (ignored beyond the interval). */
	readonly armAt: (dueAt: string | number) => void;
	readonly stop: () => void;
	/** When the one-shot timer fires next (epoch ms), or null. */
	readonly nextWakeAt: () => number | null;
};

/** Fire slightly after the due instant so the database's now() has passed it. */
export const DUE_TIMER_SLACK_MS = 250;
const COALESCE_MS = 250;
const MAX_QUEUED_INSTANTS = 1_024;

const errorSummary = (error: unknown) =>
	error instanceof Error
		? { errorName: error.name, errorMessage: error.message }
		: { errorName: "unknown", errorMessage: "unknown error" };

export const startDispatchSweep = (
	options: DispatchSweepOptions,
): DispatchSweep => {
	const { intervalMs, logger } = options;
	let stopped = false;
	let probing = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let timerAt: number | null = null;
	/** Sorted fire instants (epoch ms); the first one is armed. */
	const queued: number[] = [];

	const wake = (reason: "due" | "timer") => {
		logger.debug("Outbox dispatch wake-up", {
			event: "outbox.sweep.wake",
			reason,
		});
		options.wakeAll();
	};

	const arm = () => {
		const next = queued[0];
		if (stopped || next === undefined) {
			if (timer) clearTimeout(timer);
			timer = undefined;
			timerAt = null;
			return;
		}
		if (timer && timerAt === next) return;
		if (timer) clearTimeout(timer);
		timerAt = next;
		timer = setTimeout(fire, Math.max(0, next - Date.now()));
	};

	const fire = () => {
		timer = undefined;
		timerAt = null;
		if (stopped) return;
		const now = Date.now();
		while (queued.length > 0 && (queued[0] ?? 0) <= now) queued.shift();
		wake("timer");
		arm();
	};

	const armAt = (dueAt: string | number) => {
		if (stopped) return;
		const dueMs = typeof dueAt === "number" ? dueAt : Date.parse(dueAt);
		if (!Number.isFinite(dueMs)) return;
		const now = Date.now();
		// Beyond the interval: a later probe arms it in time.
		if (dueMs >= now + intervalMs) return;
		const fireAt = Math.max(now, dueMs + DUE_TIMER_SLACK_MS);
		const close = queued.findIndex(
			(instant) => Math.abs(instant - fireAt) <= COALESCE_MS,
		);
		if (close >= 0) {
			// Fire at the later of the two so both are due by then.
			queued[close] = Math.max(queued[close] ?? fireAt, fireAt);
			queued.sort((a, b) => a - b);
		} else {
			const at = queued.findIndex((instant) => instant > fireAt);
			queued.splice(at < 0 ? queued.length : at, 0, fireAt);
			if (queued.length > MAX_QUEUED_INSTANTS) queued.pop();
		}
		arm();
	};

	const sweep = async () => {
		if (stopped || probing) return;
		probing = true;
		try {
			const nextDue = await options.probe();
			if (stopped) return;
			options.onTick?.();
			const now = Date.now();
			const dueMs = nextDue ? Date.parse(nextDue) : Number.NaN;
			const known = Number.isFinite(dueMs);
			const dueNow = known && dueMs <= now;
			logger.debug("Outbox next-due probe", {
				event: "outbox.sweep.probe",
				dueNow,
				nextDueInMs: known ? dueMs - now : null,
			});
			if (dueNow) wake("due");
			else if (known) armAt(dueMs);
		} catch (error) {
			if (stopped) return;
			// No health tick: see sqs-dispatch.ts.
			logger.warn("Outbox next-due probe failed", {
				event: "outbox.sweep.probe_failed",
				...errorSummary(error),
			});
		} finally {
			probing = false;
		}
	};

	const interval = setInterval(() => void sweep(), intervalMs);
	// Startup sweep: drains whatever became due while no worker was listening.
	void sweep();

	return {
		armAt,
		stop: () => {
			stopped = true;
			clearInterval(interval);
			if (timer) clearTimeout(timer);
			timer = undefined;
			timerAt = null;
			queued.length = 0;
		},
		nextWakeAt: () => timerAt,
	};
};
