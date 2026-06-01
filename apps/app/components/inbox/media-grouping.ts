// ---------------------------------------------------------------------------
// Multi-image grouping (BORD-344)
// ---------------------------------------------------------------------------
// When 2+ consecutive images arrive from the same sender within ~60 seconds,
// render them as a single grid-style bubble (WhatsApp style).
// Pure functional helpers here — no React, no DOM — so they can be unit-tested
// in isolation. Consumed by message-bubble.tsx.
// ---------------------------------------------------------------------------

import type {
	ConversationAttributionSummary,
	Message,
	MessageCtwaReferral,
} from "@repo/domain";

export const IMAGE_GROUP_WINDOW_MS = 60_000;

const pad = (n: number) => String(n).padStart(2, "0");

export const getMessageDateKey = (
	iso: string | null | undefined,
): string | null => {
	if (!iso) return null;
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return null;
	return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(
		date.getUTCDate(),
	)}`;
};

const startOfUtcDayMs = (date: Date): number =>
	Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

const MONTH_LABELS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

export const formatMessageDateSeparator = (
	iso: string | null | undefined,
	now: Date = new Date(),
): string => {
	if (!iso) return "—";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "—";
	const dayDiff = Math.round(
		(startOfUtcDayMs(now) - startOfUtcDayMs(date)) / 86_400_000,
	);
	if (dayDiff === 0) return "Today";
	if (dayDiff === 1) return "Yesterday";
	const label = `${MONTH_LABELS[date.getUTCMonth()]} ${date.getUTCDate()}`;
	if (date.getUTCFullYear() === now.getUTCFullYear()) return label;
	return `${label}, ${date.getUTCFullYear()}`;
};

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

export type MessageDateSeparatorItem = {
	readonly kind: "date-separator";
	readonly key: string;
	readonly label: string;
};

export type CtwaAttributionCardItem = {
	readonly kind: "ctwa-attribution-card";
	readonly conversationId: string;
	readonly attribution: ConversationAttributionSummary;
};

/**
 * Inline orange box rendered at the message where a customer RETURNED via a
 * subsequent ad. The first (origin) ad in a thread is represented by the
 * top-of-thread card, so only the 2nd+ ad re-entries become inline items.
 */
export type CtwaInlineAttributionItem = {
	readonly kind: "ctwa-inline-attribution";
	readonly messageId: string;
	readonly referral: MessageCtwaReferral;
	readonly createdAt: string;
};

export type MessageRenderMessageItem = {
	readonly kind: "message";
	readonly message: Message;
	readonly isRunStart: boolean;
	readonly isRunEnd: boolean;
};

export type MessageRenderItem =
	| CtwaAttributionCardItem
	| CtwaInlineAttributionItem
	| MessageDateSeparatorItem
	| MessageRenderMessageItem
	| {
			readonly kind: "group";
			readonly group: Extract<MessageGroup, { kind: "image-group" }>;
	  };

export type MessageRenderModel = {
	readonly items: readonly MessageRenderItem[];
	readonly lightboxItems: readonly Message[];
	readonly messageItemsById: ReadonlyMap<string, MessageRenderMessageItem>;
};

export type MessageRunBoundaryPredicate = (a: Message, b: Message) => boolean;

const firstMessageForItem = (item: Message | MessageGroup): Message => {
	if ("createdAt" in item) return item;
	if (item.kind === "single") return item.message;
	return item.messages[0];
};

export const addDateSeparators = <T extends Message | MessageGroup>(
	items: readonly T[],
	now: Date = new Date(),
): readonly MessageRenderItem[] => {
	const out: MessageRenderItem[] = [];
	let previousDateKey: string | null = null;

	for (const item of items) {
		const first = firstMessageForItem(item);
		const dateKey = getMessageDateKey(first.createdAt);
		if (dateKey && dateKey !== previousDateKey) {
			out.push({
				kind: "date-separator",
				key: dateKey,
				label: formatMessageDateSeparator(first.createdAt, now),
			});
			previousDateKey = dateKey;
		}

		if ("createdAt" in item) {
			out.push({
				kind: "message",
				message: item,
				isRunStart: true,
				isRunEnd: true,
			});
		} else if (item.kind === "single") {
			out.push({
				kind: "message",
				message: item.message,
				isRunStart: true,
				isRunEnd: true,
			});
		} else {
			out.push({ kind: "group", group: item });
		}
	}

	return out;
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
		if (
			last.direction === msg.direction &&
			getMessageDateKey(last.createdAt) === getMessageDateKey(msg.createdAt) &&
			withinWindow(last, msg)
		) {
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

const defaultSameRun: MessageRunBoundaryPredicate = (a, b) => {
	if (a.direction !== b.direction) return false;
	if (a.authorLabel !== b.authorLabel) return false;
	const ta = new Date(a.createdAt).getTime();
	const tb = new Date(b.createdAt).getTime();
	if (Number.isNaN(ta) || Number.isNaN(tb)) return false;
	return Math.abs(tb - ta) <= 5 * 60_000;
};

export const buildMessageRenderModel = (
	messages: readonly Message[],
	options: {
		readonly now?: Date;
		readonly sameRun?: MessageRunBoundaryPredicate;
		readonly attributionCard?: Omit<CtwaAttributionCardItem, "kind"> | null;
	} = {},
): MessageRenderModel => {
	const sameRun = options.sameRun ?? defaultSameRun;
	const boundariesByMessage = new WeakMap<
		Message,
		Pick<MessageRenderMessageItem, "isRunEnd" | "isRunStart">
	>();

	for (let index = 0; index < messages.length; index += 1) {
		const message = messages[index];
		const prev = index > 0 ? messages[index - 1] : null;
		const next = index < messages.length - 1 ? messages[index + 1] : null;
		boundariesByMessage.set(message, {
			isRunStart: !prev || !sameRun(prev, message),
			isRunEnd: !next || !sameRun(message, next),
		});
	}

	// Identify SUBSEQUENT ad re-entries: walk messages chronologically and skip
	// the first inbound message carrying a CTWA referral (the origin — already
	// shown by the top card). Every later referral-bearing inbound message gets
	// an inline orange box at its position. Keyed by message id so it survives
	// image grouping.
	const inlineReferralByMessageId = new Map<
		string,
		{ readonly referral: MessageCtwaReferral; readonly createdAt: string }
	>();
	let seenOriginReferral = false;
	for (const message of messages) {
		const referral =
			message.direction === "inbound" ? message.meta?.ctwaReferral : undefined;
		if (!referral) continue;
		if (!seenOriginReferral) {
			seenOriginReferral = true;
			continue;
		}
		inlineReferralByMessageId.set(message.id, {
			referral,
			createdAt: message.createdAt,
		});
	}

	const messageItems = addDateSeparators(
		groupMessages(messages),
		options.now,
	).map((item): MessageRenderItem => {
		if (item.kind !== "message") return item;
		const boundaries = boundariesByMessage.get(item.message);
		return {
			kind: "message",
			message: item.message,
			isRunStart: boundaries?.isRunStart ?? true,
			isRunEnd: boundaries?.isRunEnd ?? true,
		};
	});

	// Splice inline attribution boxes in front of the message/group that carries
	// each subsequent referral.
	const itemsWithInlineReferrals: MessageRenderItem[] = [];
	for (const item of messageItems) {
		const referralMessageId =
			item.kind === "message"
				? inlineReferralByMessageId.has(item.message.id)
					? item.message.id
					: null
				: item.kind === "group"
					? (item.group.messages.find((m) =>
							inlineReferralByMessageId.has(m.id),
						)?.id ?? null)
					: null;
		const inlineReferral = referralMessageId
			? inlineReferralByMessageId.get(referralMessageId)
			: undefined;
		if (referralMessageId && inlineReferral) {
			itemsWithInlineReferrals.push({
				kind: "ctwa-inline-attribution",
				messageId: referralMessageId,
				referral: inlineReferral.referral,
				createdAt: inlineReferral.createdAt,
			});
		}
		itemsWithInlineReferrals.push(item);
	}

	const items: readonly MessageRenderItem[] = options.attributionCard
		? [
				{ kind: "ctwa-attribution-card", ...options.attributionCard },
				...itemsWithInlineReferrals,
			]
		: itemsWithInlineReferrals;
	const messageItemsById = new Map<string, MessageRenderMessageItem>();
	for (const item of items) {
		if (item.kind === "message") {
			messageItemsById.set(item.message.id, item);
		}
	}

	return {
		items,
		lightboxItems: collectLightboxMedia(messages),
		messageItemsById,
	};
};
