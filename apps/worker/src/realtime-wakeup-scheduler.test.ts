import { describe, expect, it, vi } from "vitest";
import { createRealtimeWakeupScheduler } from "./realtime-wakeup-scheduler";

const logger = {
	debug: vi.fn(),
	error: vi.fn(),
};

describe("createRealtimeWakeupScheduler", () => {
	it("coalesces a burst into one running cycle plus one follow-up", async () => {
		vi.useFakeTimers();
		logger.debug.mockReset();
		logger.error.mockReset();
		let release: () => void = () => undefined;
		const runCycle = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		const scheduler = createRealtimeWakeupScheduler({ logger, runCycle });

		scheduler.requestWakeup();
		scheduler.requestWakeup();
		scheduler.requestWakeup();

		expect(runCycle).toHaveBeenCalledTimes(0);
		await vi.advanceTimersByTimeAsync(0);
		expect(runCycle).toHaveBeenCalledTimes(1);
		expect(scheduler.isRunning()).toBe(true);
		expect(scheduler.isQueued()).toBe(false);

		scheduler.requestWakeup();
		scheduler.requestWakeup();
		expect(runCycle).toHaveBeenCalledTimes(1);
		expect(scheduler.isQueued()).toBe(true);

		release?.();
		await Promise.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(runCycle).toHaveBeenCalledTimes(2);
		expect(logger.debug).toHaveBeenCalledWith(
			"Realtime wakeup burst coalesced; running one follow-up cycle",
		);
	});

	it("logs failed realtime-triggered cycles and still drains a queued follow-up", async () => {
		vi.useFakeTimers();
		logger.debug.mockReset();
		logger.error.mockReset();
		const err = new Error("claim failed");
		const runCycle = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(err)
			.mockResolvedValueOnce(undefined);
		const scheduler = createRealtimeWakeupScheduler({ logger, runCycle });

		scheduler.requestWakeup();
		await vi.advanceTimersByTimeAsync(0);
		scheduler.requestWakeup();
		await Promise.resolve();
		await vi.advanceTimersByTimeAsync(0);

		expect(runCycle).toHaveBeenCalledTimes(2);
		expect(logger.error).toHaveBeenCalledWith(
			"Realtime-triggered worker cycle failed",
			{ err },
		);
	});
});
