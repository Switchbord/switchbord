/**
 * BORD-1102 (RT-4a): per-workspace `seq` tracker with gap detection and a
 * single-flight catch-up. Pure and deterministic: no I/O of its own (the
 * catch-up fetch is injected) and injectable timers. Design: impl/adr/rt.md §4.6.
 *
 * Rules, for a cursor `c` (the last applied seq):
 * - frame `toSeq <= c` → duplicate, dropped;
 * - frame `fromSeq <= c + 1` → its still-new tail is applied, `c = toSeq`;
 * - otherwise a gap → the frame is buffered and ONE catch-up runs
 *   (`fetchChanges(c)`, paging while `hasMore`); every change is applied once,
 *   in seq order, then the buffered frames' still-new tails;
 * - frames that arrive during a catch-up are buffered (deduped, bounded);
 * - `expired` (HTTP 410) → `onResync(headSeq)` once and `c = max(c, headSeq)`;
 * - `c` never moves backwards. An answer that cannot move it forward (an
 *   `expired`, a page with a hole or a `hasMore` page without progress, each
 *   with `headSeq <= c`) is inconsistent: it counts as a failure, not a resync;
 * - errors retry with backoff, bounded; then, like a buffer overflow, the
 *   tracker gives up: `onResync(newest seq seen)` once, buffer dropped;
 * - a resync ends its catch-up. The broad refresh it asks for covers every
 *   frame received before it, so a gap still left in the buffer is skipped
 *   (cursor → newest buffered seq) instead of being fetched again: at most one
 *   `onResync` per catch-up, never a fetch→resync loop.
 */
import {
	computeBackoffDelay,
	defaultRealtimeLogger,
	defaultRealtimeTimers,
	errorName,
	type RealtimeTimers,
} from "./appsync-transport";
import type {
	RealtimeCatchUpResponse,
	RealtimeChange,
	RealtimeChangesFrame,
} from "./contract";

export type RealtimeCatchUpResult =
	| { readonly kind: "ok"; readonly body: RealtimeCatchUpResponse }
	| { readonly kind: "expired"; readonly headSeq: number }
	| { readonly kind: "error" };

export const SEQ_TRACKER_MAX_BUFFERED_FRAMES = 500;
export const SEQ_TRACKER_MAX_RETRIES = 5;
/** 100 pages × 500 rows; a longer backlog is cheaper as one broad refresh. */
export const SEQ_TRACKER_MAX_PAGES = 100;

export type SeqTrackerOptions = {
	/** Last seq already reflected by the caller's state (the ticket's `headSeq`). */
	readonly initialCursor: number;
	/** `GET /api/realtime/changes?after=<after>`; must not throw (a throw = error). */
	readonly fetchChanges: (after: number) => Promise<RealtimeCatchUpResult>;
	/** Changes in seq order, each exactly once. */
	readonly onChanges: (changes: readonly RealtimeChange[]) => void;
	/**
	 * Changes were lost: refresh broadly. At most once per catch-up; `headSeq`
	 * is the new cursor, which never moves backwards.
	 */
	readonly onResync: (headSeq: number) => void;
	readonly timers?: RealtimeTimers;
	readonly random?: () => number;
	readonly maxBufferedFrames?: number;
	readonly maxRetries?: number;
	readonly maxPages?: number;
	readonly logger?: (message: string) => void;
};

export type SeqTracker = {
	readonly push: (frame: RealtimeChangesFrame) => void;
	/** Single-flight; a call during a catch-up schedules one trailing run. Never rejects. */
	readonly catchUp: () => Promise<void>;
	readonly cursor: () => number;
	readonly isCatchingUp: () => boolean;
	readonly dispose: () => void;
};

const toCursor = (value: number) =>
	Number.isSafeInteger(value) && value > 0 ? value : 0;

export const createSeqTracker = (options: SeqTrackerOptions): SeqTracker => {
	const timers = options.timers ?? defaultRealtimeTimers;
	const random = options.random ?? Math.random;
	const log = options.logger ?? defaultRealtimeLogger;
	const maxBuffered =
		options.maxBufferedFrames ?? SEQ_TRACKER_MAX_BUFFERED_FRAMES;
	const maxRetries = options.maxRetries ?? SEQ_TRACKER_MAX_RETRIES;
	const maxPages = options.maxPages ?? SEQ_TRACKER_MAX_PAGES;

	let cursor = toCursor(options.initialCursor);
	let buffer: RealtimeChangesFrame[] = [];
	let running: Promise<void> | null = null;
	let rerun = false;
	/** Bumped by every resync: an in-flight catch-up from before it is stale. */
	let generation = 0;
	let disposed = false;
	let retryTimer: unknown = null;
	let wakeRetry: (() => void) | null = null;

	const deliver = (changes: readonly RealtimeChange[]) => {
		if (disposed || changes.length === 0) return;
		try {
			options.onChanges(changes);
		} catch (error) {
			log(`onChanges threw (${errorName(error)})`);
		}
	};

	/** Applies the tail of a frame that starts at or before `cursor + 1`. */
	const applyFrame = (frame: RealtimeChangesFrame) => {
		const fresh = frame.changes.filter((item) => item.seq > cursor);
		if (fresh.length === 0) return;
		cursor = Math.max(cursor, frame.toSeq);
		deliver(fresh);
	};

	/** The newest seq seen so far: the cursor or a buffered frame. */
	const newestSeen = () =>
		buffer.reduce((max, frame) => Math.max(max, frame.toSeq), cursor);

	/**
	 * Changes were lost: one `onResync`, and the cursor only moves forward.
	 * The host's broad refresh covers every frame received before this call,
	 * so a gap still left in the buffer is skipped, not fetched again (a
	 * second fetch would get the same answer and resync again, in a loop).
	 */
	const resync = (headSeq: number) => {
		generation += 1;
		rerun = false;
		cursor = Math.max(cursor, toCursor(headSeq));
		if (!disposed) {
			try {
				options.onResync(cursor);
			} catch (error) {
				log(`onResync threw (${errorName(error)})`);
			}
		}
		if (drainBuffer()) {
			log("resync skipped a gap before buffered frames");
			cursor = newestSeen();
			buffer = [];
		}
	};

	/** Gives up on the missing range: resync to the newest seq seen so far. */
	const giveUp = () => {
		const newest = newestSeen();
		buffer = [];
		resync(newest);
	};

	/** Applies buffered frames that became contiguous; true when a gap remains. */
	const drainBuffer = (): boolean => {
		for (;;) {
			buffer = buffer
				.filter((frame) => frame.toSeq > cursor)
				.sort((a, b) => a.fromSeq - b.fromSeq);
			const next = buffer[0];
			if (!next || next.fromSeq > cursor + 1) break;
			buffer.shift();
			applyFrame(next);
		}
		return buffer.length > 0;
	};

	const bufferFrame = (frame: RealtimeChangesFrame) => {
		if (
			buffer.some(
				(item) => item.fromSeq === frame.fromSeq && item.toSeq === frame.toSeq,
			)
		) {
			return;
		}
		buffer.push(frame);
		if (buffer.length > maxBuffered) {
			log("catch-up buffer overflow; resyncing");
			giveUp();
		}
	};

	/** Applies one catch-up page in order; false when it has a hole (lost rows). */
	const applyPage = (body: RealtimeCatchUpResponse): boolean => {
		const fresh: RealtimeChange[] = [];
		let intact = true;
		for (const item of [...body.changes].sort((a, b) => a.seq - b.seq)) {
			if (item.seq <= cursor) continue;
			if (item.seq !== cursor + 1) {
				intact = false;
				break;
			}
			cursor = item.seq;
			fresh.push(item);
		}
		deliver(fresh);
		return intact;
	};

	const wait = (ms: number) =>
		new Promise<void>((resolve) => {
			wakeRetry = resolve;
			retryTimer = timers.setTimeout(() => {
				retryTimer = null;
				wakeRetry = null;
				resolve();
			}, ms);
		});

	const fetchSafely = async (after: number): Promise<RealtimeCatchUpResult> => {
		try {
			const result = await options.fetchChanges(after);
			if (result.kind === "ok" && !Array.isArray(result.body?.changes)) {
				return { kind: "error" };
			}
			return result;
		} catch (error) {
			log(`fetchChanges threw (${errorName(error)})`);
			return { kind: "error" };
		}
	};

	/** A `headSeq` at or below the cursor cannot justify a resync. */
	const advances = (headSeq: number) => toCursor(headSeq) > cursor;

	/** One catch-up: pages until `!hasMore`, then drains the buffer. */
	const round = async () => {
		const startGeneration = generation;
		let failures = 0;
		let pages = 0;
		while (!disposed && startGeneration === generation) {
			const after = cursor;
			const result = await fetchSafely(after);
			if (disposed || startGeneration !== generation) break;
			if (result.kind === "expired") {
				if (advances(result.headSeq)) {
					resync(result.headSeq);
					break;
				}
				// e.g. an off-by-one retention bound or a stale head: retry
				// with backoff; after maxRetries, give up (one resync).
				log("catch-up expired with a stale headSeq; retrying");
			} else if (result.kind === "ok") {
				const { body } = result;
				const intact = applyPage(body);
				pages += 1;
				if (intact && !body.hasMore && !drainBuffer()) break;
				if (intact && cursor > after) {
					// Progress: the next page, or closer to a buffered frame.
					if (pages < maxPages) {
						failures = 0;
						continue;
					}
					log("catch-up backlog too long; resyncing");
					resync(body.headSeq);
					break;
				}
				if ((!intact || body.hasMore) && advances(body.headSeq)) {
					log("catch-up page is incomplete; resyncing");
					resync(body.headSeq);
					break;
				}
				// Inconsistent or lagging: a hole or `hasMore` with a stale
				// headSeq, or nothing new although a buffered frame is still
				// ahead. Retry with backoff instead of resyncing or spinning.
			}
			failures += 1;
			if (failures > maxRetries) {
				log("catch-up failed repeatedly; resyncing");
				giveUp();
				break;
			}
			await wait(computeBackoffDelay(failures - 1, random));
		}
		if (!disposed && drainBuffer()) rerun = true;
	};

	const catchUp = (): Promise<void> => {
		if (disposed) return Promise.resolve();
		if (running) {
			rerun = true;
			return running;
		}
		const task = (async () => {
			try {
				do {
					rerun = false;
					await round();
				} while (rerun && !disposed);
			} catch (error) {
				log(`catch-up failed (${errorName(error)})`);
			} finally {
				running = null;
			}
		})();
		running = task;
		return task;
	};

	const push = (frame: RealtimeChangesFrame) => {
		if (disposed) return;
		if (frame.toSeq <= cursor) return;
		if (running) {
			bufferFrame(frame);
			return;
		}
		if (frame.fromSeq <= cursor + 1) {
			applyFrame(frame);
			return;
		}
		bufferFrame(frame);
		void catchUp();
	};

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		buffer = [];
		if (retryTimer !== null) timers.clearTimeout(retryTimer);
		retryTimer = null;
		const wake = wakeRetry;
		wakeRetry = null;
		wake?.();
	};

	return {
		push,
		catchUp,
		cursor: () => cursor,
		isCatchingUp: () => running !== null,
		dispose,
	};
};
