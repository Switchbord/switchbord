import type { DoorbellLane } from "@repo/queue";
import { vi } from "vitest";

/**
 * BORD-1091 test doubles for WORKER_DISPATCH=sqs: an in-memory SQS with real
 * long-poll semantics (a receive waits up to WaitTimeSeconds on fake timers and
 * returns as soon as a message arrives; abort rejects with AbortError), and a
 * stepper that fires fake timers one at a time.
 */

export const DOORBELL_TEMPLATE =
	"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}";
export const doorbellQueueUrl = (lane: DoorbellLane) =>
	DOORBELL_TEMPLATE.replace("{lane}", lane);

export type FakeQueueMessage = {
	readonly messageId: string;
	readonly receiptHandle: string;
	readonly body: string;
	readonly receiveCount: number;
};

export type ReceiveCall = {
	readonly url: string;
	readonly at: number;
	readonly waitSeconds: number;
	readonly max: number;
	readonly visibilityTimeout?: number;
	readonly signal?: AbortSignal;
};

export const createFakeDoorbellQueues = () => {
	const queues = new Map<string, FakeQueueMessage[]>();
	const waiters = new Map<string, Set<() => void>>();
	let nextId = 0;
	const receiveCalls: ReceiveCall[] = [];
	const deleted: Array<{ readonly url: string; readonly handle: string }> = [];
	const stats = { receives: 0, deleted: 0, delivered: 0 };
	let failReceives: Error | null = null;
	const messagesOf = (url: string) => {
		let list = queues.get(url);
		if (!list) {
			list = [];
			queues.set(url, list);
		}
		return list;
	};
	const waitersOf = (url: string) => {
		let set = waiters.get(url);
		if (!set) {
			set = new Set();
			waiters.set(url, set);
		}
		return set;
	};
	const take = (url: string, max: number) => messagesOf(url).splice(0, max);
	const transport = {
		receive: (
			url: string,
			options: {
				readonly waitSeconds: number;
				readonly max: number;
				readonly visibilityTimeout?: number;
				readonly signal?: AbortSignal;
			},
		): Promise<FakeQueueMessage[]> => {
			stats.receives += 1;
			receiveCalls.push({ url, at: Date.now(), ...options });
			if (failReceives) return Promise.reject(failReceives);
			if (messagesOf(url).length > 0) {
				return Promise.resolve(take(url, options.max));
			}
			return new Promise((resolve, reject) => {
				const done = () => {
					clearTimeout(timer);
					waitersOf(url).delete(onMessage);
					options.signal?.removeEventListener("abort", onAbort);
				};
				const onMessage = () => {
					done();
					// Like a real long poll, return everything that arrived in
					// this tick as one batch.
					void Promise.resolve().then(() => resolve(take(url, options.max)));
				};
				const onAbort = () => {
					done();
					reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
				};
				const timer = setTimeout(() => {
					done();
					resolve([]);
				}, options.waitSeconds * 1000);
				waitersOf(url).add(onMessage);
				if (options.signal?.aborted) onAbort();
				else options.signal?.addEventListener("abort", onAbort);
			});
		},
		deleteBatch: async (url: string, handles: readonly string[]) => {
			stats.deleted += handles.length;
			for (const handle of handles) deleted.push({ url, handle });
			return { failed: [] as string[] };
		},
	};
	const sendRaw = (lane: DoorbellLane, body: string) => {
		nextId += 1;
		stats.delivered += 1;
		const url = doorbellQueueUrl(lane);
		messagesOf(url).push({
			messageId: `m-${nextId}`,
			receiptHandle: `r-${nextId}`,
			body,
			receiveCount: 1,
		});
		for (const wake of [...waitersOf(url)]) wake();
	};
	return {
		transport,
		stats,
		receiveCalls,
		deleted,
		/** Every receive rejects with `error` until called with null. */
		failReceivesWith(error: Error | null) {
			failReceives = error;
		},
		/** Puts a raw body on a lane queue. */
		sendRaw,
		/** Rings a C3 doorbell for a job on its lane queue. */
		ring(job: {
			readonly id: string;
			readonly jobType: string;
			readonly workspaceId: string;
			readonly createdAt: string;
			readonly lane: DoorbellLane;
		}) {
			sendRaw(
				job.lane,
				JSON.stringify({
					jobId: job.id,
					kind: job.jobType,
					lane: job.lane,
					workspaceId: job.workspaceId,
					enqueuedAt: job.createdAt,
				}),
			);
		},
		inFlightReceives: () =>
			[...waiters.values()].reduce((count, set) => count + set.size, 0),
	};
};

export type FakeDoorbellQueues = ReturnType<typeof createFakeDoorbellQueues>;

export const FAKE_TIMERS = [
	"setTimeout",
	"clearTimeout",
	"setInterval",
	"clearInterval",
	"setImmediate",
	"clearImmediate",
	"Date",
] as const;

// Captured before any test fakes the timers.
const realSetImmediate = globalThis.setImmediate;
/** One real macrotask turn: every pending promise chain settles. */
export const settle = () =>
	new Promise<void>((resolve) => realSetImmediate(resolve));

/**
 * Fires fake timers one at a time (settling promises after each) until the
 * clock reaches `targetMs`, never past it. Exact and fast for long simulated
 * spans.
 */
export const runUntil = async (targetMs: number) => {
	await settle();
	if (Date.now() >= targetMs) return;
	// A no-op timer at the target stops the stepping exactly there.
	const sentinel = setTimeout(() => undefined, targetMs - Date.now());
	while (Date.now() < targetMs) {
		vi.advanceTimersToNextTimer();
		await settle();
	}
	clearTimeout(sentinel);
};

/** Steps timers until `promise` settles (bounded). */
export const runUntilSettled = async <T>(
	promise: Promise<T>,
	maxSteps = 10_000,
): Promise<T> => {
	let settled = false;
	void promise.then(
		() => {
			settled = true;
		},
		() => {
			settled = true;
		},
	);
	await settle();
	for (let i = 0; i < maxSteps && !settled; i++) {
		if (vi.getTimerCount() > 0) vi.advanceTimersToNextTimer();
		await settle();
	}
	return promise;
};
