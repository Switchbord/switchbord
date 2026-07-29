"use client";

// ---------------------------------------------------------------------------
// MessageBubble (BORD-344)
// ---------------------------------------------------------------------------
// The WhatsApp-style message bubble used in both the desktop inbox and the
// mobile stack. It handles:
//
//   - Inbound / outbound styling (subtle primary tint vs muted surface)
//   - A "tail" corner (asymmetric rounded corners on the sender side)
//   - Status ticks for outbound (sent / delivered / read)
//   - Run-aware spacing: consecutive messages from the same sender collapse
//     spacing; the timestamp appears only below the last in the run
//   - Media rendering (via MessageMedia) with optional lightbox open
//   - Draft approve / reject buttons (AI draft flow)
//   - A "Draft" badge for draft messages
//
// Runs and timestamps are determined by the parent (which has access to the
// full conversation); this component just renders what it is given.
// ---------------------------------------------------------------------------

import { Button } from "@repo/design-system/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuPortal,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { LinkifiedText } from "@repo/design-system/components/whatsapp/linkified-text";
import { cn } from "@repo/design-system/lib/utils";
import type { Message } from "@repo/domain";
import {
	BotMessageSquareIcon,
	CheckCheckIcon,
	CheckIcon,
	ChevronDownIcon,
	ClipboardIcon,
	ClipboardListIcon,
	ClockIcon,
	CornerUpLeftIcon,
	ForwardIcon,
	PencilIcon,
	SearchIcon,
	SmilePlusIcon,
	Trash2Icon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { memo, useEffect, useMemo, useState } from "react";
import { getFlowResponseEntries } from "@/lib/inbox-flow-response";
import { EMOJI_CATEGORIES, type EmojiEntry, searchEmojis } from "./emoji-data";
import type { QuotedReplyPreview, ReactionBadge } from "./media-grouping";
import { isReactionMessage } from "./media-grouping";
import { MessageMedia } from "./message-media";

// --- Status ticks --------------------------------------------------------

const StatusTicks = ({
	status,
}: {
	readonly status: Message["deliveryStatus"];
}) => {
	const t = useTranslations("inbox.messageBubble.status");

	if (status === "failed") {
		return (
			<span
				className="inline-flex items-center text-destructive"
				title={t("failed")}
			>
				<TriangleAlertIcon className="size-3" aria-label={t("failed")} />
			</span>
		);
	}
	if (status === "queued" || status === "accepted" || status === "draft") {
		return (
			<span
				className="inline-flex items-center text-muted-foreground"
				title={t(status)}
			>
				<ClockIcon className="size-3" aria-label={t(status)} />
			</span>
		);
	}
	if (status === "sent") {
		return (
			<span
				className="inline-flex items-center text-muted-foreground"
				title={t("sent")}
			>
				<CheckIcon className="size-3.5" aria-label={t("sent")} />
			</span>
		);
	}
	if (status === "delivered") {
		return (
			<span
				className="inline-flex items-center text-muted-foreground"
				title={t("delivered")}
			>
				<CheckCheckIcon className="size-3.5" aria-label={t("delivered")} />
			</span>
		);
	}
	// read → emphasised (subtle primary tint, no direct WhatsApp blue)
	return (
		<span className="inline-flex items-center text-primary" title={t("read")}>
			<CheckCheckIcon className="size-3.5" aria-label={t("read")} />
		</span>
	);
};

// BORD-351: toLocaleTimeString() varies between the Node.js server locale
// (used for SSR) and the browser locale. This mismatch triggers React
// error #418 (hydration text mismatch). Fix: render the same single <span>
// on both server and client, suppress hydration warnings on the text node
// (server "00:00" vs client actual time is cosmetic — operators can tolerate
// one render cycle with a placeholder), then update to the real time after
// mount via a state update (same strategy as <RelativeTime> in design-system).
const Timestamp = ({ iso }: { readonly iso: string }) => {
	const [text, setText] = useState("00:00");
	useEffect(() => {
		setText(formatTime(iso));
	}, [iso]);
	// suppressHydrationWarning on <span> so React does not throw #418 for
	// the text content difference between SSR ("00:00") and first hydration.
	return <span suppressHydrationWarning>{text}</span>;
};

const formatTime = (iso: string): string => {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleTimeString([], {
		hour: "2-digit",
		minute: "2-digit",
	});
};

type WhatsAppTextSegment = {
	readonly kind: "bold" | "code" | "italic" | "strike" | "text";
	readonly text: string;
};

const INLINE_MARKERS: readonly {
	readonly kind: Exclude<WhatsAppTextSegment["kind"], "code" | "text">;
	readonly marker: "*" | "_" | "~";
}[] = [
	{ kind: "bold", marker: "*" },
	{ kind: "italic", marker: "_" },
	{ kind: "strike", marker: "~" },
];

const boundaryBefore = (text: string, index: number): boolean =>
	index === 0 || /[\s([{<"'“‘]/.test(text[index - 1] ?? "");

const boundaryAfter = (text: string, index: number): boolean =>
	index >= text.length || /[\s.,!?;:)\]}>"'”’]/.test(text[index] ?? "");

const canOpenInlineMarker = (
	text: string,
	index: number,
	marker: string,
): boolean =>
	text[index] === marker &&
	boundaryBefore(text, index) &&
	!/\s/.test(text[index + marker.length] ?? "");

const canCloseInlineMarker = (
	text: string,
	index: number,
	marker: string,
): boolean =>
	text[index] === marker &&
	!/\s/.test(text[index - 1] ?? "") &&
	boundaryAfter(text, index + marker.length);

const findInlineClose = (
	text: string,
	start: number,
	marker: string,
): number => {
	for (let index = start; index < text.length; index += 1) {
		if (canCloseInlineMarker(text, index, marker)) return index;
	}
	return -1;
};

export const parseWhatsAppTextFormatting = (
	text: string,
): readonly WhatsAppTextSegment[] => {
	const segments: WhatsAppTextSegment[] = [];
	let cursor = 0;

	while (cursor < text.length) {
		let match: {
			readonly kind: WhatsAppTextSegment["kind"];
			readonly start: number;
			readonly end: number;
			readonly markerLength: number;
		} | null = null;

		const codeStart = text.indexOf("```", cursor);
		if (codeStart >= 0) {
			const codeEnd = text.indexOf("```", codeStart + 3);
			if (codeEnd > codeStart + 3) {
				match = {
					kind: "code",
					start: codeStart,
					end: codeEnd,
					markerLength: 3,
				};
			}
		}

		for (const { kind, marker } of INLINE_MARKERS) {
			let start = text.indexOf(marker, cursor);
			while (start >= 0 && !canOpenInlineMarker(text, start, marker)) {
				start = text.indexOf(marker, start + 1);
			}
			if (start < 0) continue;
			const end = findInlineClose(text, start + 1, marker);
			if (end < 0 || end <= start + 1) continue;
			if (!match || start < match.start) {
				match = { kind, start, end, markerLength: 1 };
			}
		}

		if (!match) {
			segments.push({ kind: "text", text: text.slice(cursor) });
			break;
		}

		if (match.start > cursor) {
			segments.push({ kind: "text", text: text.slice(cursor, match.start) });
		}

		segments.push({
			kind: match.kind,
			text: text.slice(match.start + match.markerLength, match.end),
		});
		cursor = match.end + match.markerLength;
	}

	return segments.filter((segment) => segment.text.length > 0);
};

const WhatsAppFormattedText = ({ text }: { readonly text: string }) => (
	<>
		{parseWhatsAppTextFormatting(text).map((segment, index) => {
			const key = `${segment.kind}-${index}-${segment.text}`;
			switch (segment.kind) {
				case "bold":
					return (
						<strong key={key}>
							<LinkifiedText text={segment.text} />
						</strong>
					);
				case "italic":
					return (
						<em key={key}>
							<LinkifiedText text={segment.text} />
						</em>
					);
				case "strike":
					return (
						<del key={key}>
							<LinkifiedText text={segment.text} />
						</del>
					);
				case "code":
					// Code spans are rendered verbatim — a URL inside ```code```
					// is intentionally not turned into a link (matches WhatsApp).
					return (
						<code
							key={key}
							className="rounded bg-background/60 px-1 py-0.5 font-mono text-[0.9em]"
						>
							{segment.text}
						</code>
					);
				default:
					return <LinkifiedText key={key} text={segment.text} />;
			}
		})}
	</>
);

const DEFAULT_REACTION_EMOJIS: readonly EmojiEntry[] = [
	{ char: "👍", name: "thumbs up", keywords: ["thumbs up", "yes", "like"] },
	{ char: "❤️", name: "red heart", keywords: ["red heart", "love"] },
	{ char: "😂", name: "joy", keywords: ["joy", "laughing", "lol"] },
	{ char: "😮", name: "open mouth", keywords: ["open mouth", "wow"] },
	{ char: "😢", name: "crying", keywords: ["crying", "sad"] },
	{ char: "🙏", name: "praying", keywords: ["praying", "thanks", "please"] },
];

const REACTION_DEFAULT_SET = new Set(
	DEFAULT_REACTION_EMOJIS.map((entry) => entry.char),
);

const ALL_REACTION_EMOJIS: readonly EmojiEntry[] = EMOJI_CATEGORIES.flatMap(
	(category) => category.emojis,
);

const ReactionEmojiMenu = ({
	message,
	onReact,
	onDone,
}: {
	readonly message: Message;
	readonly onReact: (message: Message, emoji: string) => void;
	readonly onDone: () => void;
}) => {
	const emojiT = useTranslations("inbox.emojiPicker");
	const bubbleT = useTranslations("inbox.messageBubble");
	const [query, setQuery] = useState("");
	const reactLabel = bubbleT("actions.react");
	const isSearching = query.trim().length > 0;
	const searchResults = useMemo(() => searchEmojis(query, 72), [query]);
	const entries = isSearching
		? searchResults
		: ALL_REACTION_EMOJIS.filter(
				(entry) => !REACTION_DEFAULT_SET.has(entry.char),
			).slice(0, 96);

	const selectEmoji = (emoji: string) => {
		onReact(message, emoji);
		onDone();
	};

	return (
		<div
			data-testid="reaction-emoji-menu"
			className="border-border/70 border-t p-2"
		>
			<div className="mb-2 grid grid-cols-6 gap-1">
				{DEFAULT_REACTION_EMOJIS.map((entry) => (
					<button
						key={entry.char}
						type="button"
						role="menuitem"
						aria-label={`${reactLabel} ${entry.char}`}
						title={entry.name}
						onClick={() => selectEmoji(entry.char)}
						className="flex size-8 items-center justify-center rounded-md text-xl leading-none transition-colors hover:bg-accent focus:bg-accent focus:outline-none"
					>
						{entry.char}
					</button>
				))}
			</div>
			<div className="mb-2 flex items-center gap-2 rounded-md border border-border/70 bg-background/60 px-2 py-1.5">
				<SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
				<input
					type="text"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={(event) => event.stopPropagation()}
					placeholder={emojiT("searchPlaceholder")}
					aria-label={emojiT("searchPlaceholder")}
					className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
				/>
			</div>
			<ScrollArea className="h-40">
				{entries.length > 0 ? (
					<div className="grid grid-cols-8 gap-0.5 pr-1">
						{entries.map((entry) => (
							<button
								key={`${entry.char}-${entry.name}`}
								type="button"
								role="menuitem"
								aria-label={`${reactLabel} ${entry.char}`}
								title={entry.name}
								onClick={() => selectEmoji(entry.char)}
								className="flex size-7 items-center justify-center rounded-md text-lg leading-none transition-colors hover:bg-accent focus:bg-accent focus:outline-none"
							>
								{entry.char}
							</button>
						))}
					</div>
				) : (
					<div className="px-3 py-6 text-center text-muted-foreground text-xs">
						{emojiT("noResults")}
					</div>
				)}
			</ScrollArea>
		</div>
	);
};

export const FlowResponseBubble = ({
	message,
	isRunStart,
	isRunEnd,
}: Pick<MessageBubbleProps, "isRunEnd" | "isRunStart" | "message">) => {
	const entries = getFlowResponseEntries(message);
	if (entries.length === 0) return null;

	return (
		<div
			className={cn("flex w-full justify-start", isRunEnd ? "mb-3" : "mb-0.5")}
		>
			<div
				data-flow-response-bubble
				className={cn(
					"flex w-fit max-w-[min(42rem,92%)] flex-col gap-2 rounded-2xl border border-orange-300/70 bg-orange-50 px-3.5 py-2.5 text-orange-950 shadow-[0_8px_22px_-16px_rgba(15,23,42,0.45),0_2px_8px_-5px_rgba(15,23,42,0.22)] sm:max-w-[min(44rem,78%)]",
					"dark:border-orange-500/35 dark:bg-orange-500/12 dark:text-orange-50",
					isRunStart ? "rounded-tl-md" : "rounded-l-md",
				)}
			>
				<div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-orange-700 dark:text-orange-300">
					<ClipboardListIcon className="size-4" />
					<span>Flow Response</span>
				</div>
				<div className="grid gap-1.5">
					{entries.map((entry) => (
						<div
							key={entry.key}
							className="rounded-lg border border-orange-200 bg-background/80 px-2.5 py-1.5 dark:border-orange-500/25 dark:bg-background/30"
						>
							<div className="text-[10px] font-semibold uppercase tracking-wide text-orange-700 dark:text-orange-300">
								Domanda
							</div>
							<div className="text-sm font-medium leading-5 text-foreground">
								{entry.label}
							</div>
							<div className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-orange-700 dark:text-orange-300">
								Risposta
							</div>
							<div className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-5 text-foreground [overflow-wrap:anywhere]">
								{entry.value}
							</div>
						</div>
					))}
				</div>
				{isRunEnd ? (
					<div className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
						<Timestamp iso={message.createdAt} />
					</div>
				) : null}
			</div>
		</div>
	);
};

// --- Bubble -------------------------------------------------------------

export interface MessageBubbleProps {
	readonly message: Message;
	/** True if the previous message in the list was from the same sender within a short window. */
	readonly isRunStart: boolean;
	/** True if the next message in the list is from the same sender within a short window. */
	readonly isRunEnd: boolean;
	readonly onOpenLightbox?: (messageId: string) => void;
	readonly onApproveDraft?: (messageId: string) => void;
	readonly onDismissDraft?: (messageId: string) => void;
	readonly onReply?: (message: Message) => void;
	readonly onCopy?: (message: Message) => void;
	readonly onReact?: (message: Message, emoji: string) => void;
	readonly onForward?: (message: Message) => void;
	readonly onSoftDelete?: (message: Message) => void;
	/** Custom children override — used by the multi-image grid path. */
	readonly mediaOverride?: ReactNode;
	/** Emoji reactions folded onto this message (WhatsApp-style badge). */
	readonly reactions?: readonly ReactionBadge[];
	/**
	 * Resolved preview of the message this one quotes. `null` = it quotes a
	 * message outside the loaded window (render a generic affordance).
	 */
	readonly quotedPreview?: QuotedReplyPreview | null;
}

type MessageMeta = NonNullable<Message["meta"]>;
type MessageMediaValue = NonNullable<Message["media"]>;

const stringifyComparableValue = (value: unknown): string => {
	if (value === undefined) return "";
	try {
		return JSON.stringify(value) ?? "";
	} catch {
		return String(value);
	}
};

const areMessageMetaFieldsEqual = (
	prev?: MessageMeta,
	next?: MessageMeta,
): boolean =>
	prev?.deletedAt === next?.deletedAt &&
	prev?.deletedBy === next?.deletedBy &&
	prev?.errorCode === next?.errorCode &&
	prev?.interactiveReplyId === next?.interactiveReplyId &&
	prev?.interactiveReplyTitle === next?.interactiveReplyTitle &&
	prev?.interactiveReplyDescription === next?.interactiveReplyDescription &&
	prev?.templateHeaderMediaId === next?.templateHeaderMediaId &&
	stringifyComparableValue(prev?.templateButtons) ===
		stringifyComparableValue(next?.templateButtons) &&
	prev?.mediaType === next?.mediaType &&
	prev?.clientMessageId === next?.clientMessageId &&
	prev?.client_message_id === next?.client_message_id &&
	prev?.sourceDraftId === next?.sourceDraftId &&
	prev?.aiGenerated === next?.aiGenerated &&
	prev?.replyKind === next?.replyKind &&
	stringifyComparableValue(prev?.flowResponseRedacted) ===
		stringifyComparableValue(next?.flowResponseRedacted) &&
	prev?.flowResponseParseError === next?.flowResponseParseError &&
	prev?.reactionTargetProviderMessageId ===
		next?.reactionTargetProviderMessageId &&
	prev?.reactionEmoji === next?.reactionEmoji &&
	stringifyComparableValue(prev?.unsupported) ===
		stringifyComparableValue(next?.unsupported);

const areMessageMediaFieldsEqual = (
	prev?: MessageMediaValue,
	next?: MessageMediaValue,
): boolean =>
	prev?.type === next?.type &&
	prev?.url === next?.url &&
	prev?.s3Key === next?.s3Key &&
	prev?.mimeType === next?.mimeType &&
	prev?.sha256 === next?.sha256 &&
	prev?.caption === next?.caption &&
	prev?.filename === next?.filename &&
	prev?.sizeBytes === next?.sizeBytes;

const areMessageBubbleMessagesEqual = (prev: Message, next: Message): boolean =>
	prev.id === next.id &&
	prev.body === next.body &&
	prev.direction === next.direction &&
	prev.deliveryStatus === next.deliveryStatus &&
	prev.sendMode === next.sendMode &&
	prev.authorLabel === next.authorLabel &&
	prev.createdAt === next.createdAt &&
	prev.providerMessageId === next.providerMessageId &&
	prev.templateName === next.templateName &&
	areMessageMetaFieldsEqual(prev.meta, next.meta) &&
	areMessageMediaFieldsEqual(prev.media, next.media);

const reactionsKey = (reactions?: readonly ReactionBadge[]): string =>
	reactions && reactions.length > 0
		? reactions.map((r) => `${r.direction}:${r.emoji}`).join("|")
		: "";

const areQuotedPreviewsEqual = (
	prev?: QuotedReplyPreview | null,
	next?: QuotedReplyPreview | null,
): boolean =>
	(prev ?? null) === (next ?? null) ||
	(!!prev &&
		!!next &&
		prev.authorLabel === next.authorLabel &&
		prev.body === next.body &&
		prev.direction === next.direction);

export const isAiAuthoredMessage = (message: Message): boolean =>
	message.direction === "outbound" &&
	(Boolean(message.meta?.aiGenerated) ||
		Boolean(message.meta?.sourceDraftId) ||
		message.authorLabel === "GB Agent");

type InteractiveReplyKind = "button" | "list";

const getInteractiveReply = (
	message: Message,
): {
	readonly kind: InteractiveReplyKind;
	readonly title: string;
	readonly id?: string;
	readonly description?: string;
} | null => {
	const kind: InteractiveReplyKind | null =
		message.meta?.replyKind === "interactive_button"
			? "button"
			: message.meta?.replyKind === "interactive_list"
				? "list"
				: null;
	if (!kind) return null;

	const title = message.meta?.interactiveReplyTitle ?? message.body;
	const id = message.meta?.interactiveReplyId;
	const description = message.meta?.interactiveReplyDescription;
	if (!title && !id) return null;

	return {
		kind,
		title: title || id || "",
		id,
		description,
	};
};

export const areMessageBubblePropsEqual = (
	prev: MessageBubbleProps,
	next: MessageBubbleProps,
): boolean =>
	prev.isRunStart === next.isRunStart &&
	prev.isRunEnd === next.isRunEnd &&
	prev.mediaOverride === next.mediaOverride &&
	prev.onOpenLightbox === next.onOpenLightbox &&
	prev.onApproveDraft === next.onApproveDraft &&
	prev.onDismissDraft === next.onDismissDraft &&
	prev.onReply === next.onReply &&
	prev.onCopy === next.onCopy &&
	prev.onReact === next.onReact &&
	prev.onForward === next.onForward &&
	prev.onSoftDelete === next.onSoftDelete &&
	reactionsKey(prev.reactions) === reactionsKey(next.reactions) &&
	areQuotedPreviewsEqual(prev.quotedPreview, next.quotedPreview) &&
	areMessageBubbleMessagesEqual(prev.message, next.message);

const MessageBubbleComponent = ({
	message,
	isRunStart,
	isRunEnd,
	onOpenLightbox,
	onApproveDraft,
	onDismissDraft,
	onReply,
	onCopy,
	onReact,
	onForward,
	onSoftDelete,
	mediaOverride,
	reactions,
	quotedPreview,
}: MessageBubbleProps) => {
	const t = useTranslations("inbox.messageBubble");
	const isOutbound = message.direction === "outbound";
	const aiAuthored = isAiAuthoredMessage(message);
	const isDraft = message.deliveryStatus === "draft";
	const isSticker = message.media?.type === "sticker";
	const messageType = message.meta?.mediaType;
	const unsupportedInfo = message.meta?.unsupported;
	const isUnsupported =
		messageType === "unsupported" || unsupportedInfo !== undefined;
	const isSystem = messageType === "system";
	const isDeleted = typeof message.meta?.deletedAt === "string";
	const unsupportedTypeLabel = unsupportedInfo?.type?.replaceAll("_", " ");
	const interactiveReply = getInteractiveReply(message);
	const [actionsOpen, setActionsOpen] = useState(false);
	const showActions = Boolean(
		!isDraft &&
			!isDeleted &&
			(onReply || onCopy || onReact || onForward || onSoftDelete),
	);

	// A reaction message only reaches the bubble when its target is outside the
	// loaded window (the render model folds resolvable reactions into a badge on
	// their target). Render a compact "reacted" chip so it is never lost as an
	// opaque "[reaction] 👍" text bubble.
	if (isReactionMessage(message) && message.meta?.reactionEmoji) {
		return (
			<div
				className={cn(
					"flex w-full",
					isOutbound ? "justify-end" : "justify-start",
					isRunEnd ? "mb-3" : "mb-0.5",
				)}
			>
				<div
					data-message-reaction-orphan
					className="inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-muted-foreground text-xs shadow-[0_8px_18px_-16px_rgba(15,23,42,0.35)]"
				>
					<span className="text-sm leading-none">
						{message.meta.reactionEmoji}
					</span>
					<span>{t("reactedToMessage")}</span>
				</div>
			</div>
		);
	}

	if (isDeleted) {
		return (
			<div
				className={cn(
					"flex w-full",
					isOutbound ? "justify-end" : "justify-start",
					isRunEnd ? "mb-3" : "mb-0.5",
				)}
			>
				<div
					data-message-deleted
					className={cn(
						"flex w-fit max-w-[min(32rem,88%)] items-center gap-2 rounded-2xl border border-dashed border-border/80 bg-card/70 px-3.5 py-2 text-sm italic text-muted-foreground shadow-sm",
						isOutbound ? "rounded-tr-md" : "rounded-tl-md",
					)}
				>
					<Trash2Icon className="size-3.5" aria-hidden="true" />
					<span>{t("deleted")}</span>
					{isRunEnd ? (
						<span className="text-[10px] not-italic text-muted-foreground/70">
							<Timestamp iso={message.createdAt} />
						</span>
					) : null}
				</div>
			</div>
		);
	}

	// System messages render as a centered grey chip (WhatsApp-style inline notification).
	if (isSystem) {
		return (
			<div
				className={cn(
					"flex w-full justify-center",
					isRunEnd ? "mb-3" : "mb-0.5",
				)}
			>
				<div className="inline-flex items-center rounded-full bg-card px-3 py-1 text-xs italic text-muted-foreground shadow-[0_8px_18px_-16px_rgba(15,23,42,0.35)]">
					{message.body}
				</div>
			</div>
		);
	}

	// Unsupported messages render with a faded placeholder style.
	if (isUnsupported) {
		return (
			<div
				className={cn(
					"flex w-full",
					isOutbound ? "justify-end" : "justify-start",
					isRunEnd ? "mb-3" : "mb-0.5",
				)}
			>
				<div
					className={cn(
						"flex w-fit max-w-[min(42rem,92%)] flex-col rounded-2xl border border-dashed border-muted-foreground/30 bg-card px-3.5 py-2.5 text-muted-foreground shadow-[0_8px_22px_-16px_rgba(15,23,42,0.35),0_2px_8px_-5px_rgba(15,23,42,0.16)] sm:max-w-[min(44rem,78%)]",
						isOutbound ? "rounded-tr-md" : "rounded-tl-md",
					)}
				>
					<span
						data-message-unsupported
						className="text-sm italic text-muted-foreground/80"
					>
						{unsupportedTypeLabel
							? t("unsupportedMessage.withType", {
									type: unsupportedTypeLabel,
								})
							: unsupportedInfo?.details
								? t("unsupportedMessage.withDetails", {
										details: unsupportedInfo.details,
									})
								: message.body || t("unsupportedMessage.generic")}
					</span>
					{isRunEnd ? (
						<div className="mt-1 flex items-center gap-1 text-[10px] text-muted-foreground/70">
							<Timestamp iso={message.createdAt} />
						</div>
					) : null}
				</div>
			</div>
		);
	}

	// Stickers render loose (no bubble background).
	if (isSticker && !isDraft) {
		return (
			<div
				className={`flex ${isOutbound ? "justify-end" : "justify-start"} ${
					isRunEnd ? "mb-3" : "mb-1"
				}`}
			>
				<div className="flex flex-col items-end gap-1">
					{message.media ? (
						<MessageMedia
							media={message.media}
							onOpenLightbox={
								onOpenLightbox ? () => onOpenLightbox(message.id) : undefined
							}
						/>
					) : null}
					{isRunEnd ? (
						<div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
							<Timestamp iso={message.createdAt} />
							{isOutbound ? (
								<StatusTicks status={message.deliveryStatus} />
							) : null}
						</div>
					) : null}
				</div>
			</div>
		);
	}

	// Tail is a slightly-less-rounded corner on the sender's side for the
	// first bubble in the run. Middle/end bubbles in the run have matching
	// smaller corners on the sender side to visually "stack".
	const tailClass = isOutbound
		? isRunStart
			? "rounded-2xl rounded-tr-md"
			: "rounded-2xl rounded-r-md"
		: isRunStart
			? "rounded-2xl rounded-tl-md"
			: "rounded-2xl rounded-l-md";

	const backgroundClass = isDraft
		? "border-dashed border-amber-400/70 bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-50"
		: isOutbound
			? // Outbound (send-side) bubbles use the OPAQUE emerald `success-surface`
				// theme token (light emerald in light mode, deep emerald in dark) so
				// the tiled chat background never shows through. It is a registered
				// `@theme inline` token (--color-success-surface), so unlike a one-off
				// `emerald-100` palette utility it can never be purged from the
				// production bundle and leave bubbles invisible (see #1376). Opacity
				// modifiers are intentionally omitted to keep the fill fully opaque.
				"border-success/30 bg-success-surface text-foreground"
			: "border-border/80 bg-card text-foreground dark:bg-card";

	const textAfterMedia = interactiveReply
		? null
		: message.media
			? message.body && message.body !== message.media.caption
				? message.body
				: (message.media.caption ?? null)
			: message.body;

	const hasReactions = Boolean(reactions && reactions.length > 0);
	const templateButtons =
		message.direction === "outbound" && message.sendMode === "template"
			? (message.meta?.templateButtons ?? [])
			: [];

	return (
		<div
			className={cn(
				"flex w-full",
				isOutbound ? "justify-end" : "justify-start",
				// Reactions hang off the bottom edge — reserve room so the badge
				// never overlaps the following bubble.
				hasReactions ? "mb-5" : isRunEnd ? "mb-3" : "mb-0.5",
			)}
		>
			<div
				data-message-bubble
				className={cn(
					"group relative flex w-fit max-w-[min(42rem,92%)] flex-col border px-3.5 py-2.5 shadow-[0_8px_22px_-16px_rgba(15,23,42,0.45),0_2px_8px_-5px_rgba(15,23,42,0.22)] sm:max-w-[min(44rem,78%)] dark:shadow-[0_8px_24px_-18px_rgba(0,0,0,0.65)]",
					"break-words [overflow-wrap:anywhere]",
					tailClass,
					backgroundClass,
				)}
			>
				{showActions ? (
					<div
						className={cn(
							"absolute top-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100",
							isOutbound ? "left-1" : "right-1",
						)}
					>
						<DropdownMenu open={actionsOpen} onOpenChange={setActionsOpen}>
							<DropdownMenuTrigger asChild>
								<Button
									variant="ghost"
									size="icon"
									className="size-6 bg-background/80 text-muted-foreground shadow-sm hover:text-foreground"
									aria-label={t("actions.ariaLabel")}
								>
									<ChevronDownIcon className="size-3.5" />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align={isOutbound ? "start" : "end"}
								className="w-44"
							>
								{onReply ? (
									<DropdownMenuItem onSelect={() => onReply(message)}>
										<CornerUpLeftIcon className="size-4" />
										{t("actions.reply")}
									</DropdownMenuItem>
								) : null}
								{onCopy ? (
									<DropdownMenuItem onSelect={() => onCopy(message)}>
										<ClipboardIcon className="size-4" />
										{t("actions.copy")}
									</DropdownMenuItem>
								) : null}
								{onReact && !isOutbound && message.providerMessageId ? (
									<DropdownMenuSub>
										<DropdownMenuSubTrigger>
											<SmilePlusIcon className="size-4" />
											<span>{t("actions.react")}</span>
										</DropdownMenuSubTrigger>
										<DropdownMenuPortal>
											<DropdownMenuSubContent className="w-72 p-0">
												<ReactionEmojiMenu
													message={message}
													onReact={onReact}
													onDone={() => setActionsOpen(false)}
												/>
											</DropdownMenuSubContent>
										</DropdownMenuPortal>
									</DropdownMenuSub>
								) : null}
								{onForward ? (
									<DropdownMenuItem onSelect={() => onForward(message)}>
										<ForwardIcon className="size-4" />
										{t("actions.forward")}
									</DropdownMenuItem>
								) : null}
								{onSoftDelete ? (
									<>
										<DropdownMenuSeparator />
										<DropdownMenuItem
											variant="destructive"
											onSelect={() => onSoftDelete(message)}
										>
											<Trash2Icon className="size-4" />
											{t("actions.deleteForMe")}
										</DropdownMenuItem>
									</>
								) : null}
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				) : null}

				{/* Author label — shown for the first in a run (muted, small).
				     Outbound: visible only to operators (agent attribution). */}
				{isRunStart ? (
					<div className="mb-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
						{aiAuthored ? (
							<BotMessageSquareIcon
								aria-label="AI-authored reply"
								className="size-3 text-emerald-600 dark:text-emerald-400"
							/>
						) : null}
						<span>{message.authorLabel}</span>
					</div>
				) : null}

				{/* Draft ribbon */}
				{isDraft ? (
					<div className="mb-1 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
						<PencilIcon className="size-2.5" />
						{t("draft")}
					</div>
				) : null}

				{/* Quoted reply preview (WhatsApp-style). `quotedPreview === null`
				    means the quote points outside the loaded window. */}
				{quotedPreview !== undefined &&
				message.meta?.quotedProviderMessageId ? (
					<div
						data-message-quote
						className={cn(
							"mb-1.5 max-w-full overflow-hidden rounded-md border-l-2 bg-background/40 px-2 py-1",
							quotedPreview?.direction === "outbound"
								? "border-l-success"
								: "border-l-emerald-500/70",
						)}
					>
						{quotedPreview ? (
							<>
								<div className="truncate text-[11px] font-medium text-muted-foreground">
									{quotedPreview.authorLabel}
								</div>
								<div className="truncate text-xs text-muted-foreground/90">
									{quotedPreview.body}
								</div>
							</>
						) : (
							<div className="truncate text-xs italic text-muted-foreground/80">
								{t("replyingToAMessage")}
							</div>
						)}
					</div>
				) : null}

				{/* Interactive button/list replies. Flow replies use FlowResponseBubble. */}
				{interactiveReply ? (
					<div
						data-message-interactive-reply
						className="mb-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-2 shadow-sm"
					>
						<div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
							{interactiveReply.kind === "button" ? (
								<CheckIcon className="size-3" aria-hidden="true" />
							) : (
								<ClipboardListIcon className="size-3" aria-hidden="true" />
							)}
							<span>
								{interactiveReply.kind === "button"
									? t("interactive.buttonReply")
									: t("interactive.listReply")}
							</span>
						</div>
						<div className="whitespace-pre-wrap break-words text-sm font-medium leading-5 [overflow-wrap:anywhere]">
							{interactiveReply.title}
						</div>
						{interactiveReply.description ? (
							<div className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
								{interactiveReply.description}
							</div>
						) : null}
						{interactiveReply.id ? (
							<div className="mt-1 font-mono text-[10px] text-muted-foreground/80">
								{interactiveReply.id}
							</div>
						) : null}
					</div>
				) : null}

				{/* Media */}
				{mediaOverride ? (
					<div className={textAfterMedia ? "mb-1.5" : ""}>{mediaOverride}</div>
				) : message.media ? (
					<div className={textAfterMedia ? "mb-1.5" : ""}>
						<MessageMedia
							media={message.media}
							onOpenLightbox={
								onOpenLightbox ? () => onOpenLightbox(message.id) : undefined
							}
						/>
					</div>
				) : null}

				{/* Body text */}
				{textAfterMedia ? (
					<div
						data-message-body
						className="min-w-0 whitespace-pre-wrap break-words text-sm leading-6 [overflow-wrap:anywhere]"
					>
						<WhatsAppFormattedText text={textAfterMedia} />
					</div>
				) : null}

				{templateButtons.length > 0 ? (
					<div
						data-message-template-buttons
						className="mt-2 flex w-full flex-col gap-1.5 border-border/50 border-t pt-2"
					>
						{templateButtons.map((button) => (
							<div
								key={`${button.type ?? "button"}:${button.text}`}
								className="rounded-lg border border-border/70 bg-background/70 px-3 py-1.5 text-center font-medium text-primary text-sm shadow-sm"
							>
								{button.text}
							</div>
						))}
					</div>
				) : null}

				{/* Inline timestamp + ticks row (only for last-in-run non-drafts). */}
				{isRunEnd && !isDraft ? (
					<div
						className={`mt-1 flex items-center gap-1 text-[10px] ${
							isOutbound ? "justify-end" : "justify-start"
						} text-muted-foreground`}
					>
						<Timestamp iso={message.createdAt} />
						{isOutbound ? (
							<StatusTicks status={message.deliveryStatus} />
						) : null}
					</div>
				) : null}

				{/* Hover-only timestamp for middle-of-run bubbles. */}
				{!isRunEnd && !isDraft ? (
					<div
						className={`pointer-events-none absolute bottom-1 ${
							isOutbound ? "right-2" : "left-2"
						} text-[10px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-80`}
					>
						<Timestamp iso={message.createdAt} />
					</div>
				) : null}

				{/* Draft approve / dismiss actions. */}
				{isDraft && (onApproveDraft || onDismissDraft) ? (
					<div className="mt-2 flex items-center gap-2 border-t border-amber-200 pt-2 dark:border-amber-900/40">
						{onApproveDraft ? (
							<Button
								size="sm"
								variant="default"
								className="gap-1"
								onClick={() => onApproveDraft(message.id)}
							>
								<CheckIcon className="size-3" />
								{t("approve")}
							</Button>
						) : null}
						{onDismissDraft ? (
							<Button
								size="sm"
								variant="outline"
								className="gap-1"
								onClick={() => onDismissDraft(message.id)}
							>
								<XIcon className="size-3" />
								{t("dismiss")}
							</Button>
						) : null}
					</div>
				) : null}

				{/* Emoji reaction badge(s) folded onto this message. Positioned to
				    hang off the bottom edge on the side opposite the hover
				    timestamp so the two never collide. */}
				{hasReactions ? (
					<div
						data-message-reactions
						className={cn(
							"absolute -bottom-3 z-10 inline-flex items-center gap-0.5 rounded-full border border-border/70 bg-card px-1.5 py-0.5 text-xs shadow-sm",
							isOutbound ? "left-2" : "right-2",
						)}
					>
						{reactions?.map((reaction) => (
							<span
								key={`${reaction.direction}:${reaction.emoji}`}
								className="leading-none"
							>
								{reaction.emoji}
							</span>
						))}
					</div>
				) : null}
			</div>
		</div>
	);
};

export const MessageBubble = memo(
	MessageBubbleComponent,
	areMessageBubblePropsEqual,
);
MessageBubble.displayName = "MessageBubble";

// --- Run helpers --------------------------------------------------------

const SAME_RUN_WINDOW_MS = 5 * 60_000; // 5 minutes

/**
 * Two messages are part of the same visual "run" when they share a sender
 * and the gap between them is under SAME_RUN_WINDOW_MS. Used to collapse
 * spacing and timestamps for consecutive messages.
 */
export const sameRun = (a: Message, b: Message): boolean => {
	if (a.direction !== b.direction) return false;
	if (a.authorLabel !== b.authorLabel) return false;
	const ta = new Date(a.createdAt).getTime();
	const tb = new Date(b.createdAt).getTime();
	if (Number.isNaN(ta) || Number.isNaN(tb)) return false;
	return Math.abs(tb - ta) <= SAME_RUN_WINDOW_MS;
};
