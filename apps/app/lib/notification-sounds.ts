/**
 * Web Audio API notification sound generator.
 *
 * Generates short, subtle notification sounds without requiring external
 * audio files. Keeps the bundle lean and avoids hosting assets.
 */

export type SoundVariant = "pop" | "ding" | "soft";

let audioCtx: AudioContext | null = null;

function ensureAudioContext(): AudioContext {
	if (!audioCtx) {
		audioCtx = new AudioContext();
	}
	if (audioCtx.state === "suspended") {
		void audioCtx.resume();
	}
	return audioCtx;
}

function playPop(ctx: AudioContext, duration = 0.12) {
	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.type = "sine";
	osc.frequency.setValueAtTime(880, ctx.currentTime);
	osc.frequency.exponentialRampToValueAtTime(440, ctx.currentTime + duration);
	gain.gain.setValueAtTime(0.0001, ctx.currentTime);
	gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.01);
	gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
	osc.connect(gain);
	gain.connect(ctx.destination);
	osc.start(ctx.currentTime);
	osc.stop(ctx.currentTime + duration);
}

function playDing(ctx: AudioContext, duration = 0.25) {
	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.type = "sine";
	osc.frequency.setValueAtTime(1046.5, ctx.currentTime); // C6
	osc.frequency.setValueAtTime(1318.5, ctx.currentTime + 0.08); // E6
	gain.gain.setValueAtTime(0.0001, ctx.currentTime);
	gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
	gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
	osc.connect(gain);
	gain.connect(ctx.destination);
	osc.start(ctx.currentTime);
	osc.stop(ctx.currentTime + duration);
}

function playSoft(ctx: AudioContext, duration = 0.18) {
	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.type = "triangle";
	osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
	osc.frequency.exponentialRampToValueAtTime(
		261.63,
		ctx.currentTime + duration,
	);
	gain.gain.setValueAtTime(0.0001, ctx.currentTime);
	gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.03);
	gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
	osc.connect(gain);
	gain.connect(ctx.destination);
	osc.start(ctx.currentTime);
	osc.stop(ctx.currentTime + duration);
}

/** Play a notification sound if permitted. */
export function playNotificationSound(variant: SoundVariant = "ding") {
	try {
		const ctx = ensureAudioContext();
		switch (variant) {
			case "pop":
				playPop(ctx);
				break;
			case "ding":
				playDing(ctx);
				break;
			case "soft":
				playSoft(ctx);
				break;
		}
	} catch {
		// AudioContext may be blocked by browser policy; fail silently.
	}
}

/** Test a sound variant (used by settings preview). */
export function previewSound(variant: SoundVariant) {
	playNotificationSound(variant);
}
