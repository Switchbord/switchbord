export type CancelIdleAudioWarmup = () => void;

const DEFAULT_AUDIO_WARMUP_TIMEOUT_MS = 1200;

type SchedulerOptions = {
	readonly timeoutMs?: number;
};

export const scheduleIdleAudioWarmup = (
	warmAudio: () => void,
	options: SchedulerOptions = {},
): CancelIdleAudioWarmup => {
	const timeout = options.timeoutMs ?? DEFAULT_AUDIO_WARMUP_TIMEOUT_MS;

	if (typeof globalThis.requestIdleCallback === "function") {
		const idleId = globalThis.requestIdleCallback(() => warmAudio(), {
			timeout,
		});
		return () => {
			globalThis.cancelIdleCallback?.(idleId);
		};
	}

	const timeoutId = globalThis.setTimeout(warmAudio, timeout);
	return () => {
		globalThis.clearTimeout(timeoutId);
	};
};
