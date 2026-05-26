import { afterEach, describe, expect, it, vi } from "vitest";
import { scheduleIdleAudioWarmup } from "./audio-warmup-scheduler";

describe("scheduleIdleAudioWarmup", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("defers warmAudio with requestIdleCallback when available", () => {
		const warmAudio = vi.fn();
		let idleCallback: IdleRequestCallback | undefined;
		const requestIdleCallback = vi.fn((callback: IdleRequestCallback) => {
			idleCallback = callback;
			return 7;
		});
		const cancelIdleCallback = vi.fn();
		vi.stubGlobal("requestIdleCallback", requestIdleCallback);
		vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);

		const cancel = scheduleIdleAudioWarmup(warmAudio);

		expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), {
			timeout: 1200,
		});
		expect(warmAudio).not.toHaveBeenCalled();

		idleCallback?.({ didTimeout: false, timeRemaining: () => 12 });
		expect(warmAudio).toHaveBeenCalledTimes(1);

		cancel();

		expect(cancelIdleCallback).toHaveBeenCalledWith(7);
	});

	it("falls back to a timeout and does not warm synchronously", () => {
		vi.useFakeTimers();
		vi.stubGlobal("requestIdleCallback", undefined);
		vi.stubGlobal("cancelIdleCallback", undefined);
		const warmAudio = vi.fn();

		scheduleIdleAudioWarmup(warmAudio, { timeoutMs: 50 });

		expect(warmAudio).not.toHaveBeenCalled();

		vi.advanceTimersByTime(49);
		expect(warmAudio).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(warmAudio).toHaveBeenCalledTimes(1);
	});

	it("returns a cancel function for fallback timeout warmups", () => {
		vi.useFakeTimers();
		vi.stubGlobal("requestIdleCallback", undefined);
		vi.stubGlobal("cancelIdleCallback", undefined);
		const warmAudio = vi.fn();

		const cancel = scheduleIdleAudioWarmup(warmAudio, { timeoutMs: 50 });
		cancel();
		vi.advanceTimersByTime(50);

		expect(warmAudio).not.toHaveBeenCalled();
	});
});
