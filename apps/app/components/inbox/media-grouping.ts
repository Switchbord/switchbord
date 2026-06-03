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

/**
 * A reaction folded onto its target message (WhatsApp-style emoji badge).
 * `direction` is the reactor's direction (inbound = customer, outbound =
 * operator) — at most one badge per direction survives, latest wins.
 */
export type ReactionBadge = {
	readonly emoji: string;
	readonly direction: Message["direction"];
	readonly createdAt: string;
};

/**
 * Resolved preview of the message a reply quotes. `null` means the message
 * declared a quote (`meta.quotedProviderMessageId`) but the target is not in
 * the loaded window — the bubble then shows a generic "replying to a message".
 */
export type QuotedReplyPreview = {
	readonly authorLabel: string;
	readonly body: string;
	readonly direction: Message["direction"];
};

export type MessageRenderMessageItem = {
	readonly kind: "message";
	readonly message: Message;
	readonly isRunStart: boolean;
	readonly isRunEnd: boolean;
	readonly reactions?: readonly ReactionBadge[];
	readonly quotedPreview?: QuotedReplyPreview | null;
};

export type MessageRenderItem =
	| CtwaAttributionCardItem
	| CtwaInlineAttributionItem
	| MessageDateSeparatorItem
	| MessageRenderMessageItem
	| {
			readonly kind: "group";
			readonly group: Extract<MessageGroup, { kind: "image-group" }>;
			readonly reactions?: readonly ReactionBadge[];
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

/**
 * A reaction message is a standalone row that targets another message with an
 * emoji. Inbound (customer) reactions surface `meta.reactionEmoji` +
 * `meta.reactionTargetProviderMessageId`; outbound (operator) reactions the
 * same. We also accept the legacy "[reaction]" body as a fallback signal so a
 * row that lost its meta (e.g. an older cache entry) is still treated as one.
 */
export const isReactionMessage = (message: Message): boolean => {
	if (message.meta?.reactionTargetProviderMessageId) return true;
	return message.body.startsWith("[reaction]");
};

type RawReaction = {
	readonly targetId: string;
	readonly emoji: string;
	readonly direction: Message["direction"];
	readonly createdAt: string;
};

const previewBodyForQuote = (message: Message): string => {
	const body = message.body.trim();
	if (body.length > 0) return body;
	if (message.media?.type) {
		const labels: Record<string, string> = {
			image: "Photo",
			video: "Video",
			audio: "Audio",
			document: "Document",
			sticker: "Sticker",
		};
		return labels[message.media.type] ?? "Attachment";
	}
	return "Message";
};

/**
 * Fold reaction messages into per-target badges.
 *
 * Returns the messages to render (reactions whose target is in the window are
 * removed; orphans are kept so the bubble can show a compact chip) plus a map
 * of target message id → badges. Only the latest reaction per (target,
 * reactor-direction) survives; an empty-string emoji (Meta's "removed"
 * convention) drops the badge entirely.
 */
const foldReactions = (
	messages: readonly Message[],
): {
	readonly foldedMessages: readonly Message[];
	readonly reactionsByTargetId: ReadonlyMap<string, readonly ReactionBadge[]>;
} => {
	const providerIdToMessage = new Map<string, Message>();
	const idToMessage = new Map<string, Message>();
	for (const message of messages) {
		if (isReactionMessage(message)) continue;
		if (message.providerMessageId) {
			providerIdToMessage.set(message.providerMessageId, message);
		}
		idToMessage.set(message.id, message);
	}

	const resolveTarget = (reaction: Message): Message | undefined => {
		const providerId = reaction.meta?.reactionTargetProviderMessageId;
		if (providerId) {
			const target = providerIdToMessage.get(providerId);
			if (target) return target;
		}
		// Optimistic outbound reactions reference the target by its local id
		// before a providerMessageId exists (the field is set loosely on meta).
		const localId = (reaction.meta as { reactionTargetMessageId?: string })
			?.reactionTargetMessageId;
		if (localId) {
			const target = idToMessage.get(localId);
			if (target) return target;
		}
		return undefined;
	};

	const raw: RawReaction[] = [];
	const foldedReactionIds = new Set<string>();
	for (const message of messages) {
		if (!isReactionMessage(message)) continue;
		const target = resolveTarget(message);
		if (!target) continue; // orphan — leave it in the list as a chip
		foldedReactionIds.add(message.id);
		raw.push({
			targetId: target.id,
			emoji: message.meta?.reactionEmoji ?? "",
			direction: message.direction,
			createdAt: message.createdAt,
		});
	}

	// Collapse to the latest reaction per (target, reactor-direction); drop
	// removals (empty emoji).
	const latestByKey = new Map<string, RawReaction>();
	for (const reaction of raw) {
		const key = `${reaction.targetId}:${reaction.direction}`;
		const current = latestByKey.get(key);
		if (
			!current ||
			new Date(reaction.createdAt).getTime() >=
				new Date(current.createdAt).getTime()
		) {
			latestByKey.set(key, reaction);
		}
	}
	const reactionsByTargetId = new Map<string, ReactionBadge[]>();
	for (const reaction of latestByKey.values()) {
		if (reaction.emoji === "") continue; // removed
		const list = reactionsByTargetId.get(reaction.targetId) ?? [];
		list.push({
			emoji: reaction.emoji,
			direction: reaction.direction,
			createdAt: reaction.createdAt,
		});
		reactionsByTargetId.set(reaction.targetId, list);
	}

	const foldedMessages = messages.filter((m) => !foldedReactionIds.has(m.id));
	return { foldedMessages, reactionsByTargetId };
};

const defaultSameRun: MessageRunBoundaryPredicate = (a, b) => {
	if (a.direction !== b.direction) return false;
	if (a.authorLabel !== b.authorLabel) return false;
	const ta = new Date(a.createdAt).getTime();
	const tb = new Date(b.createdAt).getTime();
	if (Number.isNaN(ta) || Number.isNaN(tb)) return false;
	return Math.abs(tb - ta) <= 5 * 60_000;
};

export const STANDARD_META_ENTRYPOINT_PROMPT =
	"Richiedi un preventivo o parla con un consulente di viaggi.";

const buildStandardMetaEntrypointReferral = (
	message: Message,
): MessageCtwaReferral | undefined => {
	if (message.direction !== "inbound") return undefined;
	if (message.body.trim() !== STANDARD_META_ENTRYPOINT_PROMPT) return undefined;
	return {
		sourceType: "entrypoint_prompt",
		sourceId: "standard-quote-consultant-prompt",
		headline: "Messaggio precompilato Meta",
		body: STANDARD_META_ENTRYPOINT_PROMPT,
		firstSeenAt: message.createdAt,
	};
};

const getInlineMetaReferralForMessage = (
	message: Message,
): MessageCtwaReferral | undefined => {
	if (message.direction !== "inbound") return undefined;
	return (
		message.meta?.ctwaReferral ?? buildStandardMetaEntrypointReferral(message)
	);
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

	// Fold reactions into per-target badges FIRST: the messages that actually
	// render (`foldedMessages`) exclude reactions whose target is in the window,
	// so run-grouping, image-grouping, lightbox and inline-referral all operate
	// on the post-fold list (removing an interior reaction changes adjacency).
	const { foldedMessages, reactionsByTargetId } = foldReactions(messages);

	// providerMessageId → message, over the rendered set, for quoted-reply
	// resolution (the quoted target must still be visible to preview it).
	const providerIdToMessage = new Map<string, Message>();
	for (const message of foldedMessages) {
		if (message.providerMessageId) {
			providerIdToMessage.set(message.providerMessageId, message);
		}
	}
	const resolveQuotedPreview = (
		message: Message,
	): QuotedReplyPreview | null | undefined => {
		const quotedId = message.meta?.quotedProviderMessageId;
		if (!quotedId) return undefined;
		const target = providerIdToMessage.get(quotedId);
		if (!target) return null; // declared a quote, but target is out of window
		return {
			authorLabel: target.authorLabel,
			body: previewBodyForQuote(target),
			direction: target.direction,
		};
	};

	const boundariesByMessage = new WeakMap<
		Message,
		Pick<MessageRenderMessageItem, "isRunEnd" | "isRunStart">
	>();

	for (let index = 0; index < foldedMessages.length; index += 1) {
		const message = foldedMessages[index];
		const prev = index > 0 ? foldedMessages[index - 1] : null;
		const next =
			index < foldedMessages.length - 1 ? foldedMessages[index + 1] : null;
		boundariesByMessage.set(message, {
			isRunStart: !prev || !sameRun(prev, message),
			isRunEnd: !next || !sameRun(message, next),
		});
	}

	// Identify Meta entry/re-entry context: walk messages chronologically and
	// render an inline orange box for every inbound referral after the thread is
	// already active. The first referral-bearing message is treated as the origin
	// only when it is also the first rendered message; otherwise it is a later
	// re-entry into an existing conversation and needs an inline marker. Meta's
	// standard prefilled quote prompt can arrive without messages[].referral, so
	// synthesize a transparent generic marker from the text alone.
	const inlineReferralByMessageId = new Map<
		string,
		{ readonly referral: MessageCtwaReferral; readonly createdAt: string }
	>();
	let seenReferral = false;
	for (let index = 0; index < foldedMessages.length; index += 1) {
		const message = foldedMessages[index];
		const referral = getInlineMetaReferralForMessage(message);
		if (!referral) continue;
		if (
			!seenReferral &&
			index === 0 &&
			(referral.sourceType !== "entrypoint_prompt" || options.attributionCard)
		) {
			seenReferral = true;
			continue;
		}
		seenReferral = true;
		inlineReferralByMessageId.set(message.id, {
			referral,
			createdAt: message.createdAt,
		});
	}

	const messageItems = addDateSeparators(
		groupMessages(foldedMessages),
		options.now,
	).map((item): MessageRenderItem => {
		if (item.kind === "group") {
			// Reactions can target any image inside the group; merge them so a
			// badge on a grouped photo is not lost.
			const groupReactions = item.group.messages.flatMap(
				(m) => reactionsByTargetId.get(m.id) ?? [],
			);
			return groupReactions.length > 0
				? { ...item, reactions: groupReactions }
				: item;
		}
		if (item.kind !== "message") return item;
		const boundaries = boundariesByMessage.get(item.message);
		return {
			kind: "message",
			message: item.message,
			isRunStart: boundaries?.isRunStart ?? true,
			isRunEnd: boundaries?.isRunEnd ?? true,
			reactions: reactionsByTargetId.get(item.message.id),
			quotedPreview: resolveQuotedPreview(item.message),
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
		lightboxItems: collectLightboxMedia(foldedMessages),
		messageItemsById,
	};
};
