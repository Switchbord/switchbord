import { afterEach, describe, expect, it, vi } from "vitest";
import { playNotificationSound } from "./notification-sounds";

type OscillatorCall = {
	readonly frequencyValues: number[];
	readonly stopTime: number | null;
};

const installAudioContextMock = () => {
	const oscillatorCalls: OscillatorCall[] = [];

	class MockAudioContext {
		readonly currentTime = 0;
		readonly destination = {};
		readonly state = "running";

		createOscillator() {
			const call: {
				frequencyValues: number[];
				stopTime: number | null;
			} = { frequencyValues: [], stopTime: null };
			oscillatorCalls.push(call);
			return {
				connect: vi.fn(),
				frequency: {
					setValueAtTime: vi.fn((value: number) => {
						call.frequencyValues.push(value);
					}),
					exponentialRampToValueAtTime: vi.fn((value: number) => {
						call.frequencyValues.push(value);
					}),
				},
				start: vi.fn(),
				stop: vi.fn((time: number) => {
					call.stopTime = time;
				}),
				type: "sine",
			};
		}

		createGain() {
			return {
				connect: vi.fn(),
				gain: {
					setValueAtTime: vi.fn(),
					exponentialRampToValueAtTime: vi.fn(),
				},
			};
		}

		resume = vi.fn();
	}

	vi.stubGlobal("AudioContext", MockAudioContext);
	return oscillatorCalls;
};

describe("notification sounds", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.resetModules();
	});

	it("uses ding when no sound variant is provided", () => {
		const oscillatorCalls = installAudioContextMock();

		playNotificationSound();

		expect(oscillatorCalls).toHaveLength(1);
		expect(oscillatorCalls[0]?.frequencyValues).toEqual([1046.5, 1318.5]);
		expect(oscillatorCalls[0]?.stopTime).toBe(0.25);
	});
});
