import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRealtimeFrame, workspaceChannelPath } from "../v2/contract";
import { AppSyncPublishError } from "./appsync-publisher";
import {
	flushWorkspaceChanges,
	getRealtimeRelayOwner,
	getRealtimeRelayStats,
	publishRealtimeSignal,
	REALTIME_FLUSH_MAX_PASSES,
	type RealtimeRelayDb,
	realtimeRelayIdle,
	resetRealtimeRelayForTests,
	runRealtimeRelaySweep,
	scheduleRealtimeFlush,
	setRealtimeRelayRuntimeForTests,
} from "./relay";
import {
	CONVERSATION,
	CURRENT_CHANNEL,
	createFakePublisher,
	createFakeRelayDb,
	deferred,
	HTTP_DOMAIN,
	installRequestContext,
	makeChange,
	PREVIOUS_CHANNEL,
	REQUEST_CONTEXT,
	removeRequestContext,
	WS_A,
	WS_B,
} from "./test-fakes";

const ON = {
	REALTIME_BACKEND: "appsync",
	REALTIME_APPSYNC_HTTP_DOMAIN: HTTP_DOMAIN,
};
const OWNER = "test-host:1:0001";
const CLAIM = "realtime_claim_publish_batch";
const COMPLETE = "realtime_complete_publish";
const RELEASE = "realtime_release_publish";
const current = workspaceChannelPath(WS_A, CURRENT_CHANNEL);
const previous = workspaceChannelPath(WS_A, PREVIOUS_CHANNEL);

let fakePublisher: ReturnType<typeof createFakePublisher>;
let sleeps: number[];
let now: number;
let errorLog: ReturnType<typeof vi.spyOn>;

const frameSeqs = (events: readonly string[]) =>
	events.map((event) => {
		const frame = parseRealtimeFrame(event);
		if (frame?.kind !== "changes") throw new Error("expected a changes frame");
		return frame.changes.map((change) => change.seq);
	});

/**
 * Gives each flight its own view of the fake db, so every RPC is attributed
 * (and rendered with what it returned). `hold` may delay the response of a
 * call the fake already executed (the nth call of `fn` by `flight`).
 */
const attributeRpcs = (
	fake: ReturnType<typeof createFakeRelayDb>,
	hold?: (flight: string, fn: string, nth: number) => Promise<void> | undefined,
) => {
	const rpcs: { flight: string; fn: string; data: unknown }[] = [];
	const counts = new Map<string, number>();
	const flightDb = (flight: string): RealtimeRelayDb => ({
		rpc: async (fn, args) => {
			const nth = (counts.get(`${flight}:${fn}`) ?? 0) + 1;
			counts.set(`${flight}:${fn}`, nth);
			const result = await fake.db.rpc(fn, args);
			rpcs.push({ flight, fn, data: result.data });
			await hold?.(flight, fn, nth);
			return result;
		},
	});
	const claimed = (data: unknown) =>
		((data as { changes?: { seq: number }[] } | null)?.changes ?? []).map(
			(change) => change.seq,
		);
	const callsOf = (flight: string) =>
		rpcs
			.filter((call) => call.flight === flight)
			.map((call) =>
				call.fn === CLAIM
					? `${CLAIM} -> [${claimed(call.data)}]`
					: `${call.fn} -> ${call.data}`,
			);
	return { flightDb, callsOf };
};

beforeEach(() => {
	resetRealtimeRelayForTests();
	fakePublisher = createFakePublisher();
	sleeps = [];
	now = Date.UTC(2026, 10, 18, 12);
	setRealtimeRelayRuntimeForTests({
		createPublisher: () => fakePublisher.publisher,
		sleep: async (ms) => {
			sleeps.push(ms);
		},
		now: () => now,
		random: () => 0.5,
	});
	errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
	resetRealtimeRelayForTests();
	removeRequestContext();
	vi.restoreAllMocks();
});

describe("flushWorkspaceChanges (claim → publish in seq order → complete)", () => {
	const flush = (
		db: ReturnType<typeof createFakeRelayDb>["db"],
		extra: Partial<Parameters<typeof flushWorkspaceChanges>[0]> = {},
	) =>
		flushWorkspaceChanges({
			db,
			publisher: fakePublisher.publisher,
			workspaceId: WS_A,
			owner: OWNER,
			...extra,
		});

	it("success: one contiguous frame on /ws/<ws>/<key>, then complete with the last seq", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [1, 2, 3].map((s) => makeChange(s)) },
		});
		await expect(flush(fake.db)).resolves.toEqual({
			status: "published",
			publishedSeq: 3,
			changes: 3,
			frames: 1,
			rounds: 1,
			more: false,
		});
		expect(fake.calls).toEqual([
			{
				fn: CLAIM,
				args: {
					p_workspace_id: WS_A,
					p_owner: OWNER,
					p_lease_seconds: 15,
					p_limit: 500,
				},
			},
			{
				fn: COMPLETE,
				args: { p_workspace_id: WS_A, p_owner: OWNER, p_published_seq: 3 },
			},
		]);
		expect(fakePublisher.published.map((p) => p.channel)).toEqual([current]);
		expect(frameSeqs(fakePublisher.published[0].events)).toEqual([[1, 2, 3]]);
		expect(fake.state(WS_A).publishedSeq).toBe(3);
	});

	it("busy when another owner holds the lease: nothing published, released or completed", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [makeChange(1)], leaseOwner: "another-process" },
		});
		await expect(flush(fake.db)).resolves.toEqual({ status: "busy" });
		expect(fake.names()).toEqual([CLAIM]);
		expect(fakePublisher.published).toHaveLength(0);
	});

	it("idle on an empty batch: releases the lease", async () => {
		const fake = createFakeRelayDb({ [WS_A]: {} });
		await expect(flush(fake.db)).resolves.toEqual({ status: "idle" });
		expect(fake.names()).toEqual([CLAIM, RELEASE]);
		expect(fake.state(WS_A).leaseOwner).toBeNull();
	});

	it("publish failure ⇒ release, never complete: the cursor does not move", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [1, 2].map((s) => makeChange(s)) },
		});
		fakePublisher.control.failWith = new AppSyncPublishError(
			"AppSync publish failed: HTTP 503",
			{ reason: "http_status", status: 503 },
		);
		await expect(flush(fake.db)).resolves.toMatchObject({
			status: "error",
			reason: "publish_failed",
		});
		expect(fake.names()).toEqual([CLAIM, RELEASE]);
		expect(fake.state(WS_A).publishedSeq).toBe(0);
		expect(fake.state(WS_A).leaseOwner).toBeNull();
		expect(errorLog).toHaveBeenCalledTimes(1);
		expect(String(errorLog.mock.calls[0])).toContain(
			"AppSyncPublishError: AppSync publish failed: HTTP 503",
		);
	});

	it("channel.rotated goes to the new channel and, alone, to the previous channel", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: {
				changes: [
					makeChange(1),
					makeChange(2, "channel.rotated"),
					makeChange(3),
				],
				previousChannelKey: PREVIOUS_CHANNEL,
			},
		});
		await expect(flush(fake.db)).resolves.toMatchObject({
			status: "published",
			publishedSeq: 3,
		});
		expect(fakePublisher.published.map((p) => p.channel)).toEqual([
			current,
			previous,
		]);
		expect(frameSeqs(fakePublisher.published[0].events)).toEqual([[1, 2, 3]]);
		const notice = parseRealtimeFrame(fakePublisher.published[1].events[0]);
		expect(notice).toMatchObject({ kind: "changes", fromSeq: 2, toSeq: 2 });
		expect(
			notice?.kind === "changes" ? notice.changes.map((c) => c.type) : [],
		).toEqual(["channel.rotated"]);
		expect(fakePublisher.published[1].events).toHaveLength(1);
	});

	it("loops while full batches come back, bounded by maxRounds", async () => {
		const changes = [1, 2, 3, 4, 5].map((s) => makeChange(s));
		const all = createFakeRelayDb({ [WS_A]: { changes } });
		await expect(flush(all.db, { batchLimit: 2 })).resolves.toEqual({
			status: "published",
			publishedSeq: 5,
			changes: 5,
			frames: 3,
			rounds: 3,
			more: false,
		});
		expect(all.names()).toEqual([
			CLAIM,
			COMPLETE,
			CLAIM,
			COMPLETE,
			CLAIM,
			COMPLETE,
		]);
		const bounded = createFakeRelayDb({ [WS_A]: { changes } });
		fakePublisher.published.length = 0;
		await expect(
			flush(bounded.db, { batchLimit: 2, maxRounds: 2 }),
		).resolves.toMatchObject({
			status: "published",
			publishedSeq: 4,
			more: true,
		});
		expect(bounded.names().filter((n) => n === CLAIM)).toHaveLength(2);
	});

	it("batchLimit is capped at RT-1's 500: a larger value still loops over full 500-row batches", async () => {
		const changes = Array.from({ length: 600 }, (_, i) => makeChange(i + 1));
		const fake = createFakeRelayDb({ [WS_A]: { changes } });
		await expect(flush(fake.db, { batchLimit: 1000 })).resolves.toMatchObject({
			status: "published",
			publishedSeq: 600,
			changes: 600,
			rounds: 2,
			more: false,
		});
		expect(
			fake.calls.filter((c) => c.fn === CLAIM).map((c) => c.args.p_limit),
		).toEqual([500, 500]);
	});

	it("an invalid change publishes nothing and releases (fail closed)", async () => {
		const fake = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		fake.state(WS_A).changes.push({
			...makeChange(2),
			fields: { body: { nested: "x" } },
		} as never);
		await expect(flush(fake.db)).resolves.toMatchObject({
			status: "error",
			reason: "invalid_change",
		});
		expect(fakePublisher.published).toHaveLength(0);
		expect(fake.names()).toEqual([CLAIM, RELEASE]);
	});

	it("RPC errors and a lost lease are errors; it never throws", async () => {
		const claimFails = createFakeRelayDb({
			[WS_A]: { changes: [makeChange(1)] },
		});
		claimFails.hooks.fail = { [CLAIM]: "permission denied for function" };
		await expect(flush(claimFails.db)).resolves.toMatchObject({
			status: "error",
			reason: "claim_failed",
		});
		expect(claimFails.names()).toEqual([CLAIM, RELEASE]);

		const lost = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		const original = fakePublisher.publisher.publish;
		fakePublisher.publisher.publish = async (channel, events) => {
			// The lease expires mid-publish and another owner takes it.
			lost.state(WS_A).leaseOwner = "another-process";
			return original(channel, events);
		};
		await expect(flush(lost.db)).resolves.toMatchObject({
			status: "error",
			reason: "lease_lost",
		});

		const throwing = {
			rpc: () => {
				throw new Error("client exploded");
			},
		};
		await expect(flush(throwing)).resolves.toMatchObject({ status: "error" });
	});
});

describe("scheduleRealtimeFlush (flag on)", () => {
	it("single-flight per workspace: calls during a flush coalesce into exactly one trailing flush", async () => {
		const fake = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		const gate = deferred();
		fakePublisher.control.gate = gate.promise;
		const getDb = vi.fn(() => fake.db);
		scheduleRealtimeFlush(WS_A, getDb, ON);
		await vi.waitFor(() => expect(fakePublisher.published).toHaveLength(1));
		// Writes commit while the first flush is publishing; each calls the hook.
		fake.state(WS_A).changes.push(makeChange(2), makeChange(3));
		scheduleRealtimeFlush(WS_A, getDb, ON);
		scheduleRealtimeFlush(WS_A, getDb, ON);
		scheduleRealtimeFlush(WS_A, getDb, ON);
		fakePublisher.control.gate = undefined;
		gate.resolve();
		await realtimeRelayIdle();
		expect(fake.names().filter((n) => n === CLAIM)).toHaveLength(2);
		expect(fakePublisher.published.map((p) => frameSeqs(p.events))).toEqual([
			[[1]],
			[[2, 3]],
		]);
		expect(fake.state(WS_A).publishedSeq).toBe(3);
		expect(getRealtimeRelayStats()).toMatchObject({
			scheduled: 4,
			coalesced: 3,
			flushes: 2,
			errors: 0,
		});
	});

	it("different workspaces flush independently", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [makeChange(1)] },
			[WS_B]: { changes: [makeChange(1)] },
		});
		scheduleRealtimeFlush(WS_A, () => fake.db, ON);
		scheduleRealtimeFlush(WS_B, () => fake.db, ON);
		await realtimeRelayIdle();
		expect(fake.state(WS_A).publishedSeq).toBe(1);
		expect(fake.state(WS_B).publishedSeq).toBe(1);
	});

	it("whole flight bounded: a storm marking every pass dirty stops after the max passes", async () => {
		const fake = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		let seq = 1;
		const original = fakePublisher.publisher.publish;
		fakePublisher.publisher.publish = async (channel, events) => {
			const result = await original(channel, events);
			// Bounded storm (12 writes), so a broken guard fails by assertion, not by hanging.
			if (seq < 12) {
				seq += 1;
				fake.state(WS_A).changes.push(makeChange(seq));
				scheduleRealtimeFlush(WS_A, () => fake.db, ON);
			}
			return result;
		};
		scheduleRealtimeFlush(WS_A, () => fake.db, ON);
		await realtimeRelayIdle();
		expect(fake.names().filter((n) => n === CLAIM)).toHaveLength(
			REALTIME_FLUSH_MAX_PASSES,
		);
		expect(REALTIME_FLUSH_MAX_PASSES).toBeLessThanOrEqual(4);
	});

	it("'busy' retries at most twice with ~250 ms jitter, then leaves the rest to the sweep", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [makeChange(1)], leaseOwner: "another-process" },
		});
		scheduleRealtimeFlush(WS_A, () => fake.db, ON);
		await realtimeRelayIdle();
		expect(fake.names()).toEqual([CLAIM, CLAIM, CLAIM]);
		expect(sleeps).toEqual([250, 250]);
		expect(fakePublisher.published).toHaveLength(0);

		resetRealtimeRelayForTests();
		const jitter: number[] = [];
		setRealtimeRelayRuntimeForTests({
			createPublisher: () => fakePublisher.publisher,
			sleep: async (ms) => {
				jitter.push(ms);
			},
			random: () => (jitter.length === 0 ? 0 : 0.999),
		});
		const freed = createFakeRelayDb({
			[WS_A]: { changes: [makeChange(1)], leaseOwner: "another-process" },
		});
		let claims = 0;
		freed.hooks.beforeClaim = () => {
			claims += 1;
			if (claims === 2) freed.state(WS_A).leaseOwner = null;
		};
		scheduleRealtimeFlush(WS_A, () => freed.db, ON);
		await realtimeRelayIdle();
		expect(jitter).toHaveLength(1);
		expect(jitter[0]).toBeGreaterThanOrEqual(200);
		expect(jitter[0]).toBeLessThanOrEqual(300);
		expect(freed.state(WS_A).publishedSeq).toBe(1);
	});

	it("never throws or rejects, even when getDb throws; logs name + message, counts", async () => {
		const waitUntil = vi.fn();
		installRequestContext(waitUntil);
		expect(() =>
			scheduleRealtimeFlush(
				WS_A,
				() => {
					throw new TypeError("db factory exploded");
				},
				ON,
			),
		).not.toThrow();
		expect(waitUntil).toHaveBeenCalledTimes(1);
		await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
		expect(getRealtimeRelayStats().errors).toBe(1);
		expect(String(errorLog.mock.calls[0])).toContain(
			"TypeError: db factory exploded",
		);
	});

	it("registers the flush with Vercel's request-context waitUntil", async () => {
		const waitUntil = vi.fn();
		installRequestContext(waitUntil);
		const fake = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		scheduleRealtimeFlush(WS_A, () => fake.db, ON);
		expect(waitUntil).toHaveBeenCalledTimes(1);
		const promise = waitUntil.mock.calls[0][0];
		expect(promise).toBeInstanceOf(Promise);
		await promise;
		expect(fake.state(WS_A).publishedSeq).toBe(1);
	});

	it("no request context, a context without waitUntil or a throwing context: still flushes", async () => {
		const contexts: unknown[] = [
			undefined,
			{ get: () => undefined },
			{ get: () => ({}) },
			{
				get: () => {
					throw new Error("context exploded");
				},
			},
		];
		for (const context of contexts) {
			resetRealtimeRelayForTests();
			setRealtimeRelayRuntimeForTests({
				createPublisher: () => fakePublisher.publisher,
			});
			(globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT] = context;
			const fake = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
			expect(() =>
				scheduleRealtimeFlush(WS_A, () => fake.db, ON),
			).not.toThrow();
			await realtimeRelayIdle();
			expect(fake.state(WS_A).publishedSeq).toBe(1);
		}
	});

	it("a hung flush is cut at the budget and frees the single-flight slot", async () => {
		setRealtimeRelayRuntimeForTests({ flushBudgetMs: 20 });
		const hung = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		hung.hooks.beforeClaim = () => new Promise<void>(() => {});
		scheduleRealtimeFlush(WS_A, () => hung.db, ON);
		await realtimeRelayIdle();
		expect(getRealtimeRelayStats()).toMatchObject({ timeouts: 1, errors: 1 });
		const fresh = createFakeRelayDb({ [WS_A]: { changes: [makeChange(1)] } });
		scheduleRealtimeFlush(WS_A, () => fresh.db, ON);
		await realtimeRelayIdle();
		expect(fresh.state(WS_A).publishedSeq).toBe(1);
	});

	it("a flight cut at its budget never publishes afterwards: the next flight is the only publisher of the workspace", async () => {
		setRealtimeRelayRuntimeForTests({ flushBudgetMs: 20 });
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [1, 2].map((s) => makeChange(s)) },
		});
		const hungClaim = deferred();
		let claims = 0;
		fake.hooks.beforeClaim = () => {
			claims += 1;
			return claims === 1 ? hungClaim.promise : undefined;
		};
		scheduleRealtimeFlush(WS_A, () => fake.db, ON);
		await realtimeRelayIdle();
		expect(getRealtimeRelayStats().timeouts).toBe(1);
		// The slot is free again: a new flight (normal budget) starts and is publishing.
		setRealtimeRelayRuntimeForTests({ flushBudgetMs: 10_000 });
		const gate = deferred();
		fakePublisher.control.gate = gate.promise;
		scheduleRealtimeFlush(WS_A, () => fake.db, ON);
		await vi.waitFor(() => expect(fakePublisher.published).toHaveLength(1));
		// The abandoned flush's claim returns only now (same owner: lease re-entered).
		hungClaim.resolve();
		await new Promise((resolve) => setTimeout(resolve, 20));
		fakePublisher.control.gate = undefined;
		gate.resolve();
		await realtimeRelayIdle();
		expect(fakePublisher.published.map((p) => frameSeqs(p.events))).toEqual([
			[[1, 2]],
		]);
		expect(fake.state(WS_A).publishedSeq).toBe(2);
	});

	it("a flight abandoned while its publish is in flight never completes or releases: the newer flight keeps the shared-owner lease, completes once and loses nothing (r2 note 1)", async () => {
		vi.useFakeTimers();
		try {
			const fake = createFakeRelayDb({
				[WS_A]: { changes: [1, 2].map((s) => makeChange(s)) },
			});
			// Each flight gets its own view of the db, so every RPC is attributed.
			const rpcs: { flight: string; fn: string; data: unknown }[] = [];
			const flightDb = (flight: string): RealtimeRelayDb => ({
				rpc: async (fn, args) => {
					const result = await fake.db.rpc(fn, args);
					rpcs.push({ flight, fn, data: result.data });
					return result;
				},
			});
			const callsOf = (flight: string) =>
				rpcs
					.filter((call) => call.flight === flight)
					.map((call) =>
						call.fn === COMPLETE ? `${call.fn} -> ${call.data}` : call.fn,
					);
			const oldPublish = deferred();
			fakePublisher.control.gate = oldPublish.promise;
			scheduleRealtimeFlush(WS_A, () => flightDb("old"), ON);
			await vi.advanceTimersByTimeAsync(1);
			expect(fakePublisher.published).toHaveLength(1);
			// The 10 s flight budget runs out while that publish is in flight.
			await vi.advanceTimersByTimeAsync(10_000);
			expect(getRealtimeRelayStats().timeouts).toBe(1);
			fake.state(WS_A).changes.push(makeChange(3));
			const newPublish = deferred();
			fakePublisher.control.gate = newPublish.promise;
			scheduleRealtimeFlush(WS_A, () => flightDb("new"), ON);
			await vi.advanceTimersByTimeAsync(1);
			// The new flight re-entered the lease (same process owner) and publishes.
			expect(callsOf("new")).toEqual([CLAIM]);
			expect(fakePublisher.published).toHaveLength(2);
			// Only now does the abandoned publish return.
			oldPublish.resolve();
			await vi.advanceTimersByTimeAsync(1);
			fakePublisher.control.gate = undefined;
			newPublish.resolve();
			await vi.advanceTimersByTimeAsync(1);
			await realtimeRelayIdle();
			expect(callsOf("old")).toEqual([CLAIM]);
			expect(callsOf("new")).toEqual([CLAIM, `${COMPLETE} -> 3`]);
			expect(fakePublisher.published.map((p) => frameSeqs(p.events))).toEqual([
				[[1, 2]], // the abandoned publish: duplicates at most
				[[1, 2, 3]], // the new flight: every change exactly once
			]);
			expect(fake.state(WS_A)).toMatchObject({
				publishedSeq: 3,
				leaseOwner: null,
			});
			// One timed-out flight is one error (r2 note 2), and nothing lost a lease.
			expect(getRealtimeRelayStats()).toMatchObject({ timeouts: 1, errors: 1 });
			expect(String(errorLog.mock.calls)).not.toContain("lease_lost");
		} finally {
			vi.useRealTimers();
		}
	});

	it("a flight whose in-flight publish fails after its deadline never releases: the newer flight keeps the shared-owner lease and completes, and the timeout is the only error (r3 B1a)", async () => {
		vi.useFakeTimers();
		try {
			const fake = createFakeRelayDb({
				[WS_A]: { changes: [1, 2].map((s) => makeChange(s)) },
			});
			const { flightDb, callsOf } = attributeRpcs(fake);
			const oldPublish = deferred();
			fakePublisher.control.gate = oldPublish.promise;
			scheduleRealtimeFlush(WS_A, () => flightDb("old"), ON);
			await vi.advanceTimersByTimeAsync(1);
			expect(fakePublisher.published).toHaveLength(1);
			// The 10 s flight budget runs out while that publish is in flight.
			await vi.advanceTimersByTimeAsync(10_000);
			expect(getRealtimeRelayStats()).toMatchObject({ timeouts: 1, errors: 1 });
			const oldAtDeadline = callsOf("old").length;
			fake.state(WS_A).changes.push(makeChange(3));
			const newPublish = deferred();
			fakePublisher.control.gate = newPublish.promise;
			scheduleRealtimeFlush(WS_A, () => flightDb("new"), ON);
			await vi.advanceTimersByTimeAsync(1);
			// The new flight re-entered the lease (same process owner).
			expect(callsOf("new")).toEqual([`${CLAIM} -> [1,2,3]`]);
			// Only now does the abandoned publish return, and it fails (a slow
			// AppSync publish usually ends in a timeout or a 5xx).
			fakePublisher.control.failWith = new Error("AppSync 503 past the budget");
			oldPublish.resolve();
			await vi.advanceTimersByTimeAsync(1);
			expect(String(errorLog.mock.calls)).toContain("publish_failed");
			fakePublisher.control.failWith = undefined;
			fakePublisher.control.gate = undefined;
			newPublish.resolve();
			await vi.advanceTimersByTimeAsync(1);
			await realtimeRelayIdle();
			// Past its deadline the old flight called nothing: no release, no complete.
			expect(callsOf("old").slice(oldAtDeadline)).toEqual([]);
			expect(callsOf("old")).toEqual([`${CLAIM} -> [1,2]`]);
			expect(callsOf("new")).toEqual([
				`${CLAIM} -> [1,2,3]`,
				`${COMPLETE} -> 3`,
			]);
			expect(fakePublisher.published.map((p) => frameSeqs(p.events))).toEqual([
				[[1, 2]], // the abandoned publish, which failed
				[[1, 2, 3]], // the new flight: every change, once
			]);
			expect(fake.state(WS_A)).toMatchObject({
				publishedSeq: 3,
				leaseOwner: null,
			});
			// The abandoned flight is one error (its timeout), not two.
			expect(getRealtimeRelayStats()).toMatchObject({ timeouts: 1, errors: 1 });
			expect(String(errorLog.mock.calls)).not.toContain("lease_lost");
		} finally {
			vi.useRealTimers();
		}
	});

	it("a flight whose trailing claim comes back empty after its deadline never releases: the newer flight keeps the shared-owner lease and completes (r3 B1b)", async () => {
		vi.useFakeTimers();
		try {
			const fake = createFakeRelayDb({
				[WS_A]: { changes: [1, 2].map((s) => makeChange(s)) },
			});
			// The old flight's second claim (its trailing pass) executes, but its
			// response is held until a newer flight has claimed.
			const trailingClaim = deferred();
			const { flightDb, callsOf } = attributeRpcs(fake, (flight, fn, nth) =>
				flight === "old" && fn === CLAIM && nth === 2
					? trailingClaim.promise
					: undefined,
			);
			const firstPublish = deferred();
			fakePublisher.control.gate = firstPublish.promise;
			scheduleRealtimeFlush(WS_A, () => flightDb("old"), ON);
			await vi.advanceTimersByTimeAsync(1);
			// A producer commits during pass 1, which buys one trailing pass.
			scheduleRealtimeFlush(WS_A, () => flightDb("old"), ON);
			await vi.advanceTimersByTimeAsync(9_000);
			fakePublisher.control.gate = undefined;
			firstPublish.resolve();
			await vi.advanceTimersByTimeAsync(1);
			// Pass 1 completed 2; the trailing claim ran empty, response outstanding.
			expect(callsOf("old")).toEqual([
				`${CLAIM} -> [1,2]`,
				`${COMPLETE} -> 2`,
				`${CLAIM} -> []`,
			]);
			// The 10 s flight budget runs out before that response arrives.
			await vi.advanceTimersByTimeAsync(1_000);
			expect(getRealtimeRelayStats()).toMatchObject({ timeouts: 1, errors: 1 });
			const oldAtDeadline = callsOf("old").length;
			fake.state(WS_A).changes.push(makeChange(3));
			const newPublish = deferred();
			fakePublisher.control.gate = newPublish.promise;
			scheduleRealtimeFlush(WS_A, () => flightDb("new"), ON);
			await vi.advanceTimersByTimeAsync(1);
			expect(callsOf("new")).toEqual([`${CLAIM} -> [3]`]);
			// Only now does the old (empty) claim return.
			trailingClaim.resolve();
			await vi.advanceTimersByTimeAsync(1);
			fakePublisher.control.gate = undefined;
			newPublish.resolve();
			await vi.advanceTimersByTimeAsync(1);
			await realtimeRelayIdle();
			// Past its deadline the old flight called nothing: no release, no complete.
			expect(callsOf("old").slice(oldAtDeadline)).toEqual([]);
			expect(callsOf("new")).toEqual([`${CLAIM} -> [3]`, `${COMPLETE} -> 3`]);
			expect(fakePublisher.published.map((p) => frameSeqs(p.events))).toEqual([
				[[1, 2]], // the old flight's pass 1, completed before its deadline
				[[3]], // the new flight
			]);
			expect(fake.state(WS_A)).toMatchObject({
				publishedSeq: 3,
				leaseOwner: null,
			});
			expect(getRealtimeRelayStats()).toMatchObject({ timeouts: 1, errors: 1 });
			expect(String(errorLog.mock.calls)).not.toContain("lease_lost");
		} finally {
			vi.useRealTimers();
		}
	});

	it("a non-canonical workspace id or a misconfigured domain never reaches the DB", async () => {
		const getDb = vi.fn();
		scheduleRealtimeFlush(WS_A.toUpperCase(), getDb, ON);
		resetRealtimeRelayForTests();
		scheduleRealtimeFlush(WS_A, getDb, { REALTIME_BACKEND: "both" });
		await realtimeRelayIdle();
		expect(getDb).not.toHaveBeenCalled();
		expect(String(errorLog.mock.calls.at(-1))).toContain(
			"REALTIME_APPSYNC_HTTP_DOMAIN",
		);
	});
});

describe("publishRealtimeSignal", () => {
	it("one signal frame per call on the workspace channel, with the bounded payload; the channel key is looked up for every signal", async () => {
		const fake = createFakeRelayDb({ [WS_A]: {} });
		const payload = {
			conversationId: CONVERSATION,
			status: "started",
			body: "synthetic body",
			error: { message: "free text" },
		};
		const signals = [
			"connector_draft_run_started",
			"connector_draft_run_completed",
			"connector_draft_run_failed",
		] as const;
		for (const signal of signals) {
			publishRealtimeSignal(WS_A, signal, payload, () => fake.db, ON);
			await realtimeRelayIdle();
		}
		expect(fake.calls).toEqual(
			signals.map(() => ({
				fn: "realtime_ensure_workspace_state",
				args: { p_workspace_id: WS_A },
			})),
		);
		expect(fakePublisher.published.map((p) => p.channel)).toEqual([
			current,
			current,
			current,
		]);
		expect(fakePublisher.published.map((p) => p.events.length)).toEqual([
			1, 1, 1,
		]);
		expect(parseRealtimeFrame(fakePublisher.published[0].events[0])).toEqual({
			v: 2,
			kind: "signal",
			workspaceId: WS_A,
			signal: "connector_draft_run_started",
			payload: { conversationId: CONVERSATION, status: "started" },
		});
	});

	it("a rotation reaches the very next signal: no channel-key cache, no flush needed (N2)", async () => {
		const fake = createFakeRelayDb({ [WS_A]: {} });
		publishRealtimeSignal(
			WS_A,
			"connector_draft_run_started",
			{},
			() => fake.db,
			ON,
		);
		await realtimeRelayIdle();
		// A member is removed: the DB rotates the key. No flush runs in this
		// process, and far less than 30 s pass.
		fake.state(WS_A).previousChannelKey = CURRENT_CHANNEL;
		fake.state(WS_A).channelKey = "c".repeat(16);
		now += 1;
		publishRealtimeSignal(
			WS_A,
			"connector_draft_run_completed",
			{},
			() => fake.db,
			ON,
		);
		await realtimeRelayIdle();
		expect(fakePublisher.published.map((p) => p.channel)).toEqual([
			current,
			workspaceChannelPath(WS_A, "c".repeat(16)),
		]);
	});

	it("an unknown signal or a non-object payload never touches the DB; failures are swallowed", async () => {
		const getDb = vi.fn();
		publishRealtimeSignal(WS_A, "typing" as never, {}, getDb, ON);
		publishRealtimeSignal(
			WS_A,
			"connector_draft_run_started",
			null as never,
			getDb,
			ON,
		);
		await realtimeRelayIdle();
		expect(getDb).not.toHaveBeenCalled();

		const fake = createFakeRelayDb({ [WS_A]: {} });
		fakePublisher.control.failWith = new Error("network down");
		expect(() =>
			publishRealtimeSignal(
				WS_A,
				"connector_draft_run_started",
				{},
				() => fake.db,
				ON,
			),
		).not.toThrow();
		await realtimeRelayIdle();
		expect(getRealtimeRelayStats().signalErrors).toBeGreaterThanOrEqual(1);
	});
});

describe("runRealtimeRelaySweep", () => {
	it("flushes each pending workspace sequentially and returns counts", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [1, 2].map((s) => makeChange(s)) },
			[WS_B]: { changes: [makeChange(1)], leaseOwner: "another-process" },
		});
		const result = await runRealtimeRelaySweep({
			db: fake.db,
			publisher: fakePublisher.publisher,
			owner: OWNER,
		});
		expect(fake.calls[0]).toEqual({
			fn: "realtime_pending_workspaces",
			args: { p_min_age_seconds: 2, p_limit: 100 },
		});
		expect(result).toEqual({
			ok: true,
			pending: 2,
			published: 1,
			idle: 0,
			busy: 1,
			errors: 0,
			changes: 2,
			skipped: 0,
		});
		expect(fake.state(WS_A).publishedSeq).toBe(2);
	});

	it("a failing pending query returns ok:false and never throws", async () => {
		const fake = createFakeRelayDb({});
		fake.hooks.fail = { realtime_pending_workspaces: "statement timeout" };
		await expect(
			runRealtimeRelaySweep({
				db: fake.db,
				publisher: fakePublisher.publisher,
			}),
		).resolves.toMatchObject({ ok: false, pending: 0 });
	});

	it("shares the single-flight registry: a producer flush during a sweep flush coalesces into it, so each change is published exactly once (N1)", async () => {
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [1, 2, 3].map((s) => makeChange(s)) },
		});
		const gate = deferred();
		fakePublisher.control.gate = gate.promise;
		// Same process: the sweep and the producer use the same owner.
		const sweep = runRealtimeRelaySweep({
			db: fake.db,
			publisher: fakePublisher.publisher,
		});
		await vi.waitFor(() => expect(fakePublisher.published).toHaveLength(1));
		// A write commits while the sweep is publishing; its producer calls the hook.
		fake.state(WS_A).changes.push(makeChange(4));
		scheduleRealtimeFlush(WS_A, () => fake.db, ON);
		await new Promise((resolve) => setTimeout(resolve, 20));
		fakePublisher.control.gate = undefined;
		gate.resolve();
		await expect(sweep).resolves.toMatchObject({
			ok: true,
			published: 1,
			errors: 0,
			changes: 4,
		});
		await realtimeRelayIdle();
		expect(
			fakePublisher.published.flatMap((p) => frameSeqs(p.events).flat()),
		).toEqual([1, 2, 3, 4]);
		expect(fake.state(WS_A).publishedSeq).toBe(4);
		expect(getRealtimeRelayStats()).toMatchObject({
			coalesced: 1,
			errors: 0,
		});
	});

	it("each sweep flush has a time budget: a hung workspace is cut and the sweep moves on", async () => {
		setRealtimeRelayRuntimeForTests({ flushBudgetMs: 20 });
		const fake = createFakeRelayDb({
			[WS_A]: { changes: [makeChange(1)] },
			[WS_B]: { changes: [makeChange(1)] },
		});
		fake.hooks.beforeClaim = (call) =>
			call.args.p_workspace_id === WS_A
				? new Promise<void>(() => {})
				: undefined;
		const outcome = await Promise.race([
			runRealtimeRelaySweep({
				db: fake.db,
				publisher: fakePublisher.publisher,
				owner: OWNER,
			}),
			new Promise((resolve) => {
				setTimeout(() => resolve("sweep still running after 1 s"), 1000);
			}),
		]);
		expect(outcome).toEqual({
			ok: true,
			pending: 2,
			published: 1,
			idle: 0,
			busy: 0,
			errors: 1,
			changes: 1,
			skipped: 0,
		});
		expect(fake.state(WS_B).publishedSeq).toBe(1);
		expect(getRealtimeRelayStats().timeouts).toBe(1);
	});
});

describe("owner id", () => {
	it("is stable per process: host:pid:random", () => {
		const owner = getRealtimeRelayOwner();
		expect(owner).toBe(getRealtimeRelayOwner());
		const [host, pid, random] = owner.split(":");
		expect(host.length).toBeGreaterThan(0);
		expect(pid).toBe(String(process.pid));
		expect(random).toMatch(/^[0-9a-f]{12}$/);
		expect(owner.length).toBeLessThanOrEqual(80);
	});
});

describe("db seam", () => {
	it("a supabase-js client satisfies RealtimeRelayDb (checked by tsc)", () => {
		const accept = (getDb: () => RealtimeRelayDb) => getDb;
		const client = {} as SupabaseClient;
		expect(typeof accept(() => client)).toBe("function");
	});
});
