// ---------------------------------------------------------------------------
// Multi-image grouping (BORD-344)
// ---------------------------------------------------------------------------
// When 2+ consecutive images arrive from the same sender within ~60 seconds,
// render them as a single grid-style bubble (WhatsApp style).
// Pure functional helpers here — no React, no DOM — so they can be unit-tested
// in isolation. Consumed by message-bubble.tsx.
// ---------------------------------------------------------------------------

import type { Message } from "@repo/domain";

export const IMAGE_GROUP_WINDOW_MS = 60_000;

/**
 * A group is either:
 *  - a single message (kind === "single"), or
 *  - a run of 2+ consecutive image messages from the same sender within
 *    IMAGE_GROUP_WINDOW_MS of the previous image in the run (kind === "image-group").
 */
export type MessageGroup =
	| { readonly kind: "single"; readonly message: Message }
	| {
			readonly kind: "image-group";
			readonly direction: Message["direction"];
			readonly messages: readonly Message[];
	  };

const isGroupableImage = (message: Message): boolean => {
	// Captionless photo-style images group into a grid. Stickers are visually
	// distinct (loose, no bubble) so they don't grid. Images WITH captions are
	// rendered individually so the caption stays attached.
	if (!message.media) return false;
	if (message.media.type !== "image") return false;
	if (message.media.caption && message.media.caption.trim().length > 0) {
		return false;
	}
	// Draft-ish messages shouldn't participate in grouping — keep the single
	// bubble rendering so operators can review/approve/reject each one.
	if (message.deliveryStatus === "draft") return false;
	return true;
};

const withinWindow = (a: Message, b: Message): boolean => {
	const ta = new Date(a.createdAt).getTime();
	const tb = new Date(b.createdAt).getTime();
	if (Number.isNaN(ta) || Number.isNaN(tb)) return false;
	return Math.abs(tb - ta) <= IMAGE_GROUP_WINDOW_MS;
};

/**
 * Fold a chronological list of messages into groups. Groups are emitted in
 * the original order. Only runs of 2+ images qualify for "image-group"; a
 * lone image stays a "single".
 */
export const groupMessages = (
	messages: readonly Message[],
): readonly MessageGroup[] => {
	const out: MessageGroup[] = [];
	let run: Message[] = [];

	const flushRun = () => {
		if (run.length === 0) return;
		if (run.length === 1) {
			out.push({ kind: "single", message: run[0] });
		} else {
			out.push({
				kind: "image-group",
				direction: run[0].direction,
				messages: run.slice(),
			});
		}
		run = [];
	};

	for (const msg of messages) {
		if (!isGroupableImage(msg)) {
			flushRun();
			out.push({ kind: "single", message: msg });
			continue;
		}

		if (run.length === 0) {
			run.push(msg);
			continue;
		}

		const last = run[run.length - 1];
		if (last.direction === msg.direction && withinWindow(last, msg)) {
			run.push(msg);
		} else {
			flushRun();
			run.push(msg);
		}
	}

	flushRun();
	return out;
};

/**
 * Flat list of messages with viewable media (image/video/audio) in
 * chronological order — used by the lightbox for arrow-key navigation.
 * Documents aren't lightboxed (we just download them).
 */
export const collectLightboxMedia = (
	messages: readonly Message[],
): readonly Message[] =>
	messages.filter((m) => {
		if (!m.media?.url) return false;
		return (
			m.media.type === "image" ||
			m.media.type === "sticker" ||
			m.media.type === "video" ||
			m.media.type === "audio"
		);
	});
