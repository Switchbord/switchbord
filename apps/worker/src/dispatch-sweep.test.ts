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
		sweep.armAt(iso(1_000 + 2_100)); // within 250 ms: coalesced (later wins)
		expect(sweep.nextWakeAt()).toBe(START + 3_100 + DUE_TIMER_SLACK_MS);
		sweep.armAt(iso(1_000 + 120_000)); // beyond the interval: ignored
		expect(vi.getTimerCount()).toBe(2); // the interval + one one-shot timer
		await runUntil(START + 30_000);
		sweep.stop();
		expect(wakes).toEqual([
			3_100 + DUE_TIMER_SLACK_MS,
			6_000 + DUE_TIMER_SLACK_MS,
		]);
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

	test("a probe still in flight is not stacked by the next interval", async () => {
		let release: (value: string | null) => void = () => undefined;
		const probe = vi.fn(
			() =>
				new Promise<string | null>((resolve) => {
					release = resolve;
				}),
		);
		const { sweep } = setup(probe, 30_000);
		await runUntil(START + 95_000);
		expect(probe).toHaveBeenCalledTimes(1);
		release(null);
		await runUntil(START + 120_000);
		sweep.stop();
		expect(probe).toHaveBeenCalledTimes(2);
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
