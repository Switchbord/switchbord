import type { Logger } from "@repo/observability";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FAKE_TIMERS, runUntil } from "./__tests__/fake-doorbell-queues";
import { DUE_TIMER_SLACK_MS, startDispatchSweep } from "./dispatch-sweep";

/**
 * BORD-1091 (ADR Q §3.3): the next-due safety sweep of WORKER_DISPATCH=sqs.
 * It never claims: it probes, and wakes one loop per worker lane when work is
 * due now or at the instant of its one-shot timer.
 */

const START = Date.parse("2026-11-18T10:00:00.000Z");
const iso = (offsetMs: number) => new Date(START + offsetMs).toISOString();

const recordingLogger = () => {
	const lines: Array<{
		readonly level: string;
		readonly payload?: Record<string, unknown>;
	}> = [];
	const record =
		(level: string) =>
		(_message: string, payload?: Record<string, unknown>) => {
			lines.push({ level, payload });
		};
	const logger: Logger = {
		debug: record("debug"),
		info: record("info"),
		warn: record("warn"),
		error: record("error"),
	};
	return { logger, lines };
};

const setup = (probe: () => Promise<string | null>, intervalMs = 60_000) => {
	const wakes: number[] = [];
	const ticks: number[] = [];
	const { logger, lines } = recordingLogger();
	const sweep = startDispatchSweep({
		intervalMs,
		probe,
		wakeAll: () => wakes.push(Date.now() - START),
		onTick: () => ticks.push(Date.now() - START),
		logger,
	});
	return { sweep, wakes, ticks, lines };
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: [...FAKE_TIMERS], now: START });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("next-due safety sweep", () => {
	test("probes once at startup and every interval: 60 probes/h at 60 s, never a wake while nothing is due", async () => {
		const probe = vi.fn(async () => null);
		const { sweep, wakes, ticks, lines } = setup(probe);
		await runUntil(START + 3_600_000 - 1);
		sweep.stop();
		expect(probe).toHaveBeenCalledTimes(60);
		expect(wakes).toEqual([]);
		expect(ticks).toHaveLength(60);
		expect(lines.filter((line) => line.level === "debug")[0]).toEqual({
			level: "debug",
			payload: {
				event: "outbox.sweep.probe",
				dueNow: false,
				nextDueInMs: null,
			},
		});
	});

	test("due now wakes the lanes at once; due within the interval arms the one-shot timer for that instant", async () => {
		const answers = [iso(-5_000), iso(60_000 + 7_000), null];
		const probe = vi.fn(async () => answers.shift() ?? null);
		const { sweep, wakes, lines } = setup(probe);
		await runUntil(START + 120_000);
		sweep.stop();
		// 0 s: a job due 5 s ago → wake now. 60 s: next due at 67 s → timer.
		expect(wakes).toEqual([0, 67_000 + DUE_TIMER_SLACK_MS]);
		expect(
			lines
				.filter((line) => line.payload?.event === "outbox.sweep.wake")
				.map((line) => line.payload?.reason),
		).toEqual(["due", "timer"]);
		expect(
			lines.find((line) => line.payload?.event === "outbox.sweep.probe")
				?.payload,
		).toEqual({
			event: "outbox.sweep.probe",
			dueNow: true,
			nextDueInMs: -5_000,
		});
	});

	test("an instant beyond the interval is left to a later probe", async () => {
		const dueAt = 9 * 60_000 + 30_000;
		const probe = vi.fn(async () => iso(dueAt));
		const { sweep, wakes } = setup(probe);
		// The 8 min probe sees it 90 s ahead (beyond 60 s): nothing armed.
		await runUntil(START + 9 * 60_000 - 1);
		expect(wakes).toEqual([]);
		expect(sweep.nextWakeAt()).toBeNull();
		// The 9 min probe sees it 30 s ahead: one-shot timer.
		await runUntil(START + 9 * 60_000 + 1);
		expect(sweep.nextWakeAt()).toBe(START + dueAt + DUE_TIMER_SLACK_MS);
		await runUntil(START + 9 * 60_000 + 59_000);
		sweep.stop();
		expect(wakes).toEqual([dueAt + DUE_TIMER_SLACK_MS]);
	});

	test("a retry the worker writes 5 s ahead fires at ~5 s; one timer only, replaced by an earlier instant, later ones queued", async () => {
		const { sweep, wakes } = setup(async () => null);
		await runUntil(START + 1_000);
		sweep.armAt(iso(1_000 + 5_000));
		expect(sweep.nextWakeAt()).toBe(START + 6_000 + DUE_TIMER_SLACK_MS);
		sweep.armAt(iso(1_000 + 2_000)); // earlier: replaces the armed timer
		expect(sweep.nextWakeAt()).toBe(START + 3_000 + DUE_TIMER_SLACK_MS);
		sweep.armAt(iso(1_000 + 1_900)); // just before: covered by the armed one
		expect(sweep.nextWakeAt()).toBe(START + 3_000 + DUE_TIMER_SLACK_MS);
		sweep.armAt(iso(1_000 + 2_100)); // just after: own entry, nothing postponed
		expect(sweep.nextWakeAt()).toBe(START + 3_000 + DUE_TIMER_SLACK_MS);
		sweep.armAt(iso(1_000 + 120_000)); // beyond the interval: ignored
		expect(vi.getTimerCount()).toBe(2); // the interval + one one-shot timer
		await runUntil(START + 30_000);
		sweep.stop();
		expect(wakes).toEqual([
			3_000 + DUE_TIMER_SLACK_MS,
			3_100 + DUE_TIMER_SLACK_MS,
			6_000 + DUE_TIMER_SLACK_MS,
		]);
	});

	test("review N4: coalescing never postpones an armed instant (20 instants 200 ms apart)", async () => {
		const { sweep, wakes } = setup(async () => null);
		await runUntil(START + 1_000);
		sweep.armAt(iso(1_000 + 5_000));
		for (let i = 1; i <= 20; i++) sweep.armAt(iso(1_000 + 5_000 + 200 * i));
		await runUntil(START + 20_000);
		sweep.stop();
		expect(wakes[0]).toBe(6_000 + DUE_TIMER_SLACK_MS);
		// Every instant fired no later than its own due + 250 ms slack + 250 ms.
		expect(Math.max(...wakes)).toBeLessThanOrEqual(10_000 + 500);
	});

	test("review N2: a hung probe times out (min(10 s, interval / 2)) as a failure, is aborted, and the next interval probes again", async () => {
		const signals: AbortSignal[] = [];
		let calls = 0;
		const probe = vi.fn((signal?: AbortSignal) => {
			if (signal) signals.push(signal);
			calls += 1;
			return calls === 1
				? new Promise<string | null>(() => undefined)
				: Promise.resolve(iso(-1));
		});
		const { sweep, wakes, ticks, lines } = setup(probe);
		await runUntil(START + 10_001);
		expect(ticks).toEqual([]);
		expect(
			lines.find((line) => line.payload?.event === "outbox.sweep.probe_failed")
				?.payload,
		).toMatchObject({ errorName: "TimeoutError" });
		expect(signals[0]?.aborted).toBe(true);
		await runUntil(START + 61_000);
		sweep.stop();
		expect(probe).toHaveBeenCalledTimes(2);
		expect(wakes).toEqual([60_000]);
		expect(ticks).toEqual([60_000]);
	});

	test("a failed probe neither ticks nor wakes and is logged without throwing; the next one recovers", async () => {
		let fail = true;
		const probe = vi.fn(async () => {
			if (fail) throw new Error("connect ECONNREFUSED");
			return iso(-1);
		});
		const { sweep, wakes, ticks, lines } = setup(probe, 30_000);
		await runUntil(START + 1);
		expect(ticks).toEqual([]);
		expect(wakes).toEqual([]);
		expect(
			lines.find((line) => line.payload?.event === "outbox.sweep.probe_failed")
				?.payload,
		).toMatchObject({
			errorName: "Error",
			errorMessage: "connect ECONNREFUSED",
		});
		fail = false;
		await runUntil(START + 30_000);
		sweep.stop();
		expect(ticks).toEqual([30_000]);
		expect(wakes).toEqual([30_000]);
	});

	test("probes never overlap: a slow probe (under the min(10 s, interval / 2) bound) finishes before the next interval", async () => {
		let active = 0;
		let maxActive = 0;
		const probe = vi.fn(async () => {
			active += 1;
			maxActive = Math.max(maxActive, active);
			await new Promise((resolve) => setTimeout(resolve, 9_000));
			active -= 1;
			return null;
		});
		const { sweep, ticks, lines } = setup(probe, 30_000);
		await runUntil(START + 95_000);
		sweep.stop();
		expect(probe).toHaveBeenCalledTimes(4);
		expect(maxActive).toBe(1);
		// Probes at 0, 30, 60 and 90 s, each done 9 s later (the last one is
		// still in flight when the sweep stops at 95 s).
		expect(ticks).toEqual([9_000, 39_000, 69_000]);
		expect(
			lines.filter(
				(line) => line.payload?.event === "outbox.sweep.probe_failed",
			),
		).toEqual([]);
	});

	test("stop() clears the interval and the one-shot timer", async () => {
		const probe = vi.fn(async () => iso(20_000));
		const { sweep, wakes } = setup(probe);
		await runUntil(START + 1_000);
		expect(sweep.nextWakeAt()).not.toBeNull();
		sweep.stop();
		expect(sweep.nextWakeAt()).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
		sweep.armAt(iso(5_000));
		expect(vi.getTimerCount()).toBe(0);
		expect(wakes).toEqual([]);
	});
});
