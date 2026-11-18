import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeChange, RealtimeChangesFrame } from "./contract";
import {
	createSeqTracker,
	type RealtimeCatchUpResult,
	SEQ_TRACKER_MAX_RETRIES,
	type SeqTrackerOptions,
} from "./seq-tracker";

const WS = "0b9b1c7e-5d2a-4f53-9c3e-8a1d2b3c4d5e";
const CONV = "11111111-2222-4333-8444-555555555555";

const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, index) => from + index);

const change = (seq: number): RealtimeChange => ({
	v: 2,
	seq,
	type: "conversation.updated",
	ids: { conversationId: CONV },
	fields: {},
	at: "2026-11-18T12:00:00.000Z",
});

const frame = (fromSeq: number, toSeq = fromSeq): RealtimeChangesFrame => ({
	v: 2,
	kind: "changes",
	workspaceId: WS,
	fromSeq,
	toSeq,
	changes: range(fromSeq, toSeq).map(change),
});

const page = (
	after: number,
	seqs: number[],
	hasMore = false,
	headSeq = seqs.at(-1) ?? after,
): RealtimeCatchUpResult => ({
	kind: "ok",
	body: {
		v: 2,
		workspaceId: WS,
		after,
		changes: seqs.map(change),
		nextAfter: seqs.at(-1) ?? after,
		hasMore,
		headSeq,
	},
});

const flush = async () => {
	for (let index = 0; index < 25; index += 1) await Promise.resolve();
};

const setup = (overrides: Partial<SeqTrackerOptions> = {}) => {
	const fetches: {
		readonly after: number;
		readonly resolve: (result: RealtimeCatchUpResult) => void;
	}[] = [];
	const applied: number[][] = [];
	const resyncs: number[] = [];
	const tracker = createSeqTracker({
		initialCursor: 5,
		fetchChanges: (after) =>
			new Promise<RealtimeCatchUpResult>((resolve) => {
				fetches.push({ after, resolve });
			}),
		onChanges: (changes) => {
			applied.push(changes.map((item) => item.seq));
		},
		onResync: (headSeq) => {
			resyncs.push(headSeq);
		},
		random: () => 0,
		logger: () => {},
		...overrides,
	});
	const resolveFetch = (index: number, result: RealtimeCatchUpResult) => {
		const pending = fetches[index];
		if (!pending) throw new Error(`no fetch #${index}`);
		pending.resolve(result);
	};
	return {
		tracker,
		fetches,
		applied,
		resyncs,
		resolveFetch,
		seqs: () => applied.flat(),
	};
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("seq tracker", () => {
	it("applies contiguous frames in order and advances the cursor", () => {
		const t = setup();
		t.tracker.push(frame(6));
		t.tracker.push(frame(7, 9));
		expect(t.applied).toEqual([[6], [7, 8, 9]]);
		expect(t.tracker.cursor()).toBe(9);
		expect(t.fetches).toHaveLength(0);
	});

	it("drops duplicate frames (toSeq <= cursor) and applies only the new tail of an overlapping frame", () => {
		const t = setup();
		t.tracker.push(frame(3, 5));
		t.tracker.push(frame(5));
		t.tracker.push(frame(6));
		t.tracker.push(frame(6));
		t.tracker.push(frame(4, 8));
		t.tracker.push(frame(7, 8));
		expect(t.seqs()).toEqual([6, 7, 8]);
		expect(t.fetches).toHaveLength(0);
	});

	it("runs exactly one catch-up for 10 concurrent gap frames and applies every change once, in order", async () => {
		const t = setup();
		for (const seq of range(10, 19)) t.tracker.push(frame(seq));
		expect(t.fetches.map((item) => item.after)).toEqual([5]);
		expect(t.tracker.isCatchingUp()).toBe(true);
		t.resolveFetch(0, page(5, range(6, 19)));
		await flush();
		expect(t.fetches).toHaveLength(1);
		expect(t.seqs()).toEqual(range(6, 19));
		expect(t.tracker.cursor()).toBe(19);
		expect(t.tracker.isCatchingUp()).toBe(false);
	});

	it("pages with nextAfter until hasMore is false", async () => {
		const t = setup();
		t.tracker.push(frame(12));
		t.resolveFetch(0, page(5, [6, 7, 8], true, 12));
		await flush();
		expect(t.fetches.map((item) => item.after)).toEqual([5, 8]);
		t.resolveFetch(1, page(8, [9, 10, 11, 12]));
		await flush();
		expect(t.seqs()).toEqual(range(6, 12));
		expect(t.fetches).toHaveLength(2);
	});

	it("buffers frames that arrive during a catch-up and applies their still-new tail afterwards, deduped", async () => {
		const t = setup();
		t.tracker.push(frame(10));
		t.tracker.push(frame(11, 12));
		t.tracker.push(frame(11, 12));
		t.tracker.push(frame(9, 13));
		expect(t.applied).toEqual([]);
		t.resolveFetch(0, page(5, range(6, 10)));
		await flush();
		expect(t.seqs()).toEqual(range(6, 13));
		expect(t.fetches).toHaveLength(1);
	});

	it("on an expired cursor resyncs exactly once and moves the cursor to headSeq", async () => {
		const t = setup();
		for (const seq of range(10, 19)) t.tracker.push(frame(seq));
		t.resolveFetch(0, { kind: "expired", headSeq: 15 });
		await flush();
		expect(t.resyncs).toEqual([15]);
		expect(t.seqs()).toEqual([16, 17, 18, 19]);
		expect(t.tracker.cursor()).toBe(19);
		expect(t.fetches).toHaveLength(1);
	});

	it("retries a failed catch-up with backoff, bounded, then resyncs to the newest seq it has seen", async () => {
		const t = setup({ maxRetries: 3 });
		t.tracker.push(frame(10));
		t.resolveFetch(0, { kind: "error" });
		await flush();
		expect(t.fetches).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(499);
		expect(t.fetches).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(t.fetches).toHaveLength(2);
		t.resolveFetch(1, { kind: "error" });
		await flush();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(t.fetches).toHaveLength(3);
		t.resolveFetch(2, { kind: "error" });
		await flush();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(t.fetches).toHaveLength(4);
		t.resolveFetch(3, { kind: "error" });
		await flush();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(t.fetches).toHaveLength(4);
		expect(t.resyncs).toEqual([10]);
		expect(t.tracker.cursor()).toBe(10);
		expect(t.tracker.isCatchingUp()).toBe(false);
		t.tracker.push(frame(11));
		expect(t.seqs()).toEqual([11]);
	});

	it("recovers normally when a retried catch-up succeeds", async () => {
		const t = setup();
		t.tracker.push(frame(8));
		t.resolveFetch(0, { kind: "error" });
		await flush();
		await vi.advanceTimersByTimeAsync(500);
		t.resolveFetch(1, page(5, [6, 7, 8]));
		await flush();
		expect(t.seqs()).toEqual([6, 7, 8]);
		expect(t.resyncs).toEqual([]);
	});

	it("does not spin when a catch-up returns nothing while a buffered frame is still ahead", async () => {
		const t = setup();
		t.tracker.push(frame(10));
		t.resolveFetch(0, page(5, []));
		await flush();
		expect(t.fetches).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(500);
		expect(t.fetches).toHaveLength(2);
		t.resolveFetch(1, page(5, range(6, 9)));
		await flush();
		expect(t.seqs()).toEqual(range(6, 10));
	});

	it("drops the buffer and resyncs once when it overflows; the stale catch-up result is ignored", async () => {
		const t = setup({ maxBufferedFrames: 3 });
		t.tracker.push(frame(10));
		t.tracker.push(frame(11));
		t.tracker.push(frame(12));
		expect(t.resyncs).toEqual([]);
		t.tracker.push(frame(13));
		expect(t.resyncs).toEqual([13]);
		expect(t.tracker.cursor()).toBe(13);
		t.resolveFetch(0, page(5, range(6, 10)));
		await flush();
		expect(t.applied).toEqual([]);
		t.tracker.push(frame(14));
		expect(t.seqs()).toEqual([14]);
		expect(t.resyncs).toEqual([13]);
		expect(t.fetches).toHaveLength(1);
	});

	it("treats a hole inside a catch-up page as lost changes and resyncs to headSeq", async () => {
		const t = setup();
		t.tracker.push(frame(10));
		t.resolveFetch(0, page(5, [6, 7, 9, 10], false, 10));
		await flush();
		expect(t.seqs()).toEqual([6, 7]);
		expect(t.resyncs).toEqual([10]);
		expect(t.tracker.cursor()).toBe(10);
	});

	it("catchUp() is single-flight with one trailing run for calls made while in flight", async () => {
		const t = setup();
		const first = t.tracker.catchUp();
		const second = t.tracker.catchUp();
		void t.tracker.catchUp();
		expect(t.fetches).toHaveLength(1);
		t.resolveFetch(0, page(5, [6]));
		await flush();
		expect(t.fetches.map((item) => item.after)).toEqual([5, 6]);
		t.resolveFetch(1, page(6, []));
		await first;
		await second;
		expect(t.fetches).toHaveLength(2);
		expect(t.seqs()).toEqual([6]);
	});

	it("keeps order when onChanges throws, and delivers nothing after dispose()", async () => {
		let calls = 0;
		const t = setup({
			onChanges: () => {
				calls += 1;
				throw new Error("callback failure");
			},
		});
		t.tracker.push(frame(6));
		t.tracker.push(frame(7));
		expect(calls).toBe(2);
		expect(t.tracker.cursor()).toBe(7);
		t.tracker.push(frame(10));
		t.tracker.dispose();
		t.resolveFetch(0, page(7, [8, 9, 10]));
		await flush();
		t.tracker.push(frame(8));
		expect(calls).toBe(2);
		expect(vi.getTimerCount()).toBe(0);
	});
});

/** A catch-up server that answers after a fake 100 ms round trip. */
const latentServer = (answer: (after: number) => RealtimeCatchUpResult) => {
	const afters: number[] = [];
	const fetchChanges = (after: number) =>
		new Promise<RealtimeCatchUpResult>((resolve) => {
			afters.push(after);
			setTimeout(() => resolve(answer(after)), 100);
		});
	return { afters, fetchChanges };
};

const inconsistentServers: readonly {
	readonly name: string;
	readonly answer: (after: number) => RealtimeCatchUpResult;
}[] = [
	{
		name: "410 with headSeq 0",
		answer: () => ({ kind: "expired", headSeq: 0 }),
	},
	{
		name: "410 with headSeq = after",
		answer: (after) => ({ kind: "expired", headSeq: after }),
	},
	{
		name: "a page with a hole and a stale headSeq",
		answer: (after) => page(after, [after + 2], false, 2),
	},
	{
		name: "a hasMore page of stale rows and a stale headSeq",
		answer: (after) => page(after, [after - 1, after], true, 2),
	},
];

describe("seq tracker: monotonic cursor, bounded resync (review B1)", () => {
	it("pins M4: a stale frame never moves the cursor, before or during a catch-up", async () => {
		const t = setup();
		t.tracker.push(frame(6, 7));
		t.tracker.push(frame(3));
		t.tracker.push(frame(2, 4));
		expect(t.tracker.cursor()).toBe(7);
		t.tracker.push(frame(8));
		expect(t.seqs()).toEqual([6, 7, 8]);
		expect(t.fetches).toHaveLength(0);
		t.tracker.push(frame(12));
		t.tracker.push(frame(4, 5));
		t.resolveFetch(0, page(8, [9, 10, 11]));
		await flush();
		expect(t.seqs()).toEqual(range(6, 12));
		expect(t.tracker.cursor()).toBe(12);
		expect(t.resyncs).toEqual([]);
	});

	it("a 410 whose headSeq is behind the cursor keeps the cursor and re-delivers nothing (T1)", async () => {
		const t = setup({ initialCursor: 10 });
		t.tracker.push(frame(12));
		t.resolveFetch(0, { kind: "expired", headSeq: 3 });
		await flush();
		expect(t.tracker.cursor()).toBe(10);
		expect(t.resyncs).toEqual([]);
		expect(t.fetches).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(500);
		expect(t.fetches.map((item) => item.after)).toEqual([10, 10]);
		t.resolveFetch(1, page(10, [11]));
		await flush();
		expect(t.seqs()).toEqual([11, 12]);
		expect(t.tracker.cursor()).toBe(12);
		expect(t.resyncs).toEqual([]);
	});

	it.each(
		inconsistentServers,
	)("a server that keeps answering $name while a frame is buffered ahead: bounded fetches, one resync, cursor never back (T2/T3)", async ({
		answer,
	}) => {
		const server = latentServer(answer);
		const t = setup({ initialCursor: 10, fetchChanges: server.fetchChanges });
		t.tracker.push(frame(12));
		await vi.advanceTimersByTimeAsync(10_000);
		// fetches at 0, 0.6, 1.7, 3.8 and 7.9 s (round trip + backoff), no resync yet
		expect(server.afters).toEqual([10, 10, 10, 10, 10]);
		expect(t.resyncs).toEqual([]);
		expect(t.tracker.cursor()).toBe(10);
		await vi.advanceTimersByTimeAsync(50_000);
		expect(server.afters).toHaveLength(SEQ_TRACKER_MAX_RETRIES + 1);
		expect(t.resyncs).toEqual([12]);
		expect(t.tracker.cursor()).toBe(12);
		expect(t.seqs()).toEqual([]);
		expect(t.tracker.isCatchingUp()).toBe(false);
		await vi.advanceTimersByTimeAsync(600_000);
		expect(server.afters).toHaveLength(SEQ_TRACKER_MAX_RETRIES + 1);
		expect(t.resyncs).toEqual([12]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("a 410 whose headSeq is still behind a buffered frame resyncs once and skips to that frame: no second fetch, no loop", async () => {
		const server = latentServer(() => ({ kind: "expired", headSeq: 7 }));
		const t = setup({ fetchChanges: server.fetchChanges });
		t.tracker.push(frame(10));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(server.afters).toEqual([5]);
		expect(t.resyncs).toEqual([7]);
		expect(t.tracker.cursor()).toBe(10);
		expect(t.seqs()).toEqual([]);
		t.tracker.push(frame(11));
		expect(t.seqs()).toEqual([11]);
		expect(server.afters).toEqual([5]);
	});

	it("the page cap resyncs once and keeps the cursor even with a stale headSeq", async () => {
		const t = setup({ maxPages: 2 });
		t.tracker.push(frame(20));
		t.resolveFetch(0, page(5, [6, 7], true, 3));
		await flush();
		t.resolveFetch(1, page(7, [8, 9], true, 3));
		await flush();
		expect(t.seqs()).toEqual([6, 7, 8, 9]);
		expect(t.resyncs).toEqual([9]);
		expect(t.tracker.cursor()).toBe(20);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(t.fetches).toHaveLength(2);
	});
});
