// ---------------------------------------------------------------------------
// Scroll helpers (BORD-344)
// ---------------------------------------------------------------------------
// Pure helpers for the inbox message pane's scroll behavior. Split out so the
// rules can be unit-tested without rendering the whole workspace.
// ---------------------------------------------------------------------------

import type {
	InboxThreadLastSeenMessage,
	InboxThreadScrollPosition,
} from "@/stores/inbox-thread-scroll-store";
import type { MessageRenderItem } from "./media-grouping";

export const NEAR_BOTTOM_THRESHOLD_PX = 120;

export interface ScrollViewportMetrics {
	readonly scrollTop: number;
	readonly scrollHeight: number;
	readonly clientHeight: number;
}

/**
 * Returns true when the viewport is within NEAR_BOTTOM_THRESHOLD_PX of the
 * bottom edge. Used to decide whether the operator is "pinned" to the latest
 * message (new messages follow) or reading history (new messages wait behind
 * the scroll-to-bottom button).
 */
export const isWithinBottomThreshold = (
	metrics: ScrollViewportMetrics,
	threshold: number = NEAR_BOTTOM_THRESHOLD_PX,
): boolean => {
	const distanceFromBottom =
		metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
	return distanceFromBottom <= threshold;
};

/**
 * Locate the Radix ScrollArea viewport ancestor of a given node.
 * The sentinel div placed at the end of the message list lives inside a
 * Radix ScrollArea; the actual scrollable element is the viewport marked
 * with `data-radix-scroll-area-viewport`. Using scrollIntoView() doesn't
 * reliably work across that boundary — we set scrollTop directly instead.
 */
export const findRadixViewport = (node: Element | null): HTMLElement | null => {
	if (!node) return null;
	const el = node.closest("[data-radix-scroll-area-viewport]");
	return (el as HTMLElement | null) ?? null;
};

export const shouldRenderVirtualizedThread = ({
	mounted,
	renderItemCount,
}: {
	readonly mounted: boolean;
	readonly renderItemCount: number;
}): boolean => mounted && renderItemCount > 0;

/**
 * react-virtuoso `followOutput` gate (BORD-344 scroll-anchor).
 *
 * `followOutput` is invoked by Virtuoso whenever the item count changes. The
 * thread pane passes "is the operator pinned to the bottom" here: when they
 * are, the new message is followed smoothly; when they scrolled up to read
 * history, returning `false` leaves the viewport alone so an incoming message
 * (or a late image load) can never yank them back down.
 */
export const resolveFollowOutput = (isAtBottom: boolean): "smooth" | false =>
	isAtBottom ? "smooth" : false;

// ---------------------------------------------------------------------------
// Thread scroll memory (per conversation, session-only)
// ---------------------------------------------------------------------------

/** DOM attribute carrying each rendered thread row's stable key. */
export const THREAD_ITEM_KEY_ATTRIBUTE = "data-thread-item-key";

/**
 * Starting `firstItemIndex` for the virtualized thread. Virtuoso needs a
 * positive number it can decrease when rows are prepended; this leaves room
 * for far more history than a session can load.
 */
export const THREAD_FIRST_ITEM_INDEX_BASE = 1_000_000;

/** Stable React / Virtuoso key for a thread render item. */
export const getThreadItemKey = (item: MessageRenderItem): string => {
	switch (item.kind) {
		case "ctwa-attribution-card":
			return "ctwa-attribution-card";
		case "ctwa-inline-attribution":
			return `ctwa-inline-${item.messageId}`;
		case "date-separator":
			return `date-${item.key}`;
		case "group":
			return `group-${item.group.messages[0]?.id ?? "empty"}`;
		default:
			return item.message.id;
	}
};

export interface ThreadViewportAnchor {
	readonly key: string;
	/** Row top minus viewport top, in px (≤ 0 when partly scrolled out). */
	readonly offset: number;
}

/**
 * First thread row intersecting the visible viewport, read from DOM geometry.
 * Virtuoso's `rangeChanged` cannot be used for this: it reports the first
 * *rendered* row, which includes the `increaseViewportBy` overscan above the
 * viewport (800px in the inbox) — for a short thread that is always row 0.
 */
export const getThreadViewportAnchor = (
	scroller: HTMLElement,
): ThreadViewportAnchor | null => {
	const viewport = scroller.getBoundingClientRect();
	if (viewport.bottom <= viewport.top) return null;
	const rows = scroller.querySelectorAll<HTMLElement>(
		`[${THREAD_ITEM_KEY_ATTRIBUTE}]`,
	);
	for (const row of rows) {
		const bounds = row.getBoundingClientRect();
		if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
			const key = row.getAttribute(THREAD_ITEM_KEY_ATTRIBUTE);
			if (!key) return null;
			return { key, offset: Math.min(0, bounds.top - viewport.top) };
		}
	}
	return null;
};

/** Where a freshly mounted thread should start. */
export type ThreadInitialLocation =
	| { readonly index: "LAST"; readonly align: "end" }
	| {
			readonly index: number;
			readonly align: "start" | "center";
			readonly offset?: number;
	  };

export interface ResolvedThreadInitialLocation {
	readonly location: ThreadInitialLocation;
	/** True when the operator lands away from the latest message. */
	readonly startsAwayFromBottom: boolean;
	/** The remembered position that was restored, if any. */
	readonly restored: InboxThreadScrollPosition | null;
}

/**
 * Opening a conversation lands on its latest message unless the operator
 * scrolled up in it earlier this session (restore that exact row) or a search
 * hit asks for a specific row. A remembered row that is no longer in the
 * thread falls back to the latest message — never to the first one.
 */
export const resolveThreadInitialLocation = ({
	items,
	remembered,
	searchAnchorIndex,
}: {
	readonly items: readonly MessageRenderItem[];
	readonly remembered: InboxThreadScrollPosition | null | undefined;
	readonly searchAnchorIndex?: number | null;
}): ResolvedThreadInitialLocation => {
	if (
		typeof searchAnchorIndex === "number" &&
		searchAnchorIndex >= 0 &&
		searchAnchorIndex < items.length
	) {
		return {
			location: { index: searchAnchorIndex, align: "center" },
			startsAwayFromBottom: true,
			restored: null,
		};
	}
	if (remembered) {
		const index = items.findIndex(
			(item) => getThreadItemKey(item) === remembered.anchorKey,
		);
		if (index >= 0) {
			return {
				location: {
					index,
					align: "start",
					offset: Math.max(0, -remembered.anchorOffset),
				},
				startsAwayFromBottom: true,
				restored: remembered,
			};
		}
	}
	return {
		location: { index: "LAST", align: "end" },
		startsAwayFromBottom: false,
		restored: null,
	};
};

const isMessageRow = (item: MessageRenderItem): boolean =>
	item.kind === "message" || item.kind === "group";

/**
 * How many rows were inserted (positive) or removed (negative) above the
 * first message row that both lists share. Drives Virtuoso's
 * `firstItemIndex`, which keeps the visible rows in place when older history
 * is prepended — e.g. the cached tail of a thread growing into the full
 * `/messages` window. Date separators and the attribution card are skipped as
 * reference rows because they keep their key while rows are inserted after
 * them.
 */
export const resolvePrependedItemCount = (
	previous: readonly MessageRenderItem[],
	next: readonly MessageRenderItem[],
): number => {
	if (previous.length === 0 || next.length === 0) return 0;
	const nextIndexByKey = new Map<string, number>();
	for (let index = 0; index < next.length; index += 1) {
		nextIndexByKey.set(getThreadItemKey(next[index]), index);
	}
	for (let index = 0; index < previous.length; index += 1) {
		const item = previous[index];
		if (!isMessageRow(item)) continue;
		const nextIndex = nextIndexByKey.get(getThreadItemKey(item));
		if (nextIndex === undefined) continue;
		return nextIndex - index;
	}
	return 0;
};

const LOCAL_MESSAGE_ID_PREFIX = "local-";

const latestMessageOf = (
	items: readonly MessageRenderItem[],
): MessageRenderItem | undefined => {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index];
		if (isMessageRow(item)) return item;
	}
	return undefined;
};

/** Newest message in the thread, used as the "seen" watermark. */
export const getLatestThreadMessage = (
	items: readonly MessageRenderItem[],
): InboxThreadLastSeenMessage | null => {
	const item = latestMessageOf(items);
	if (!item) return null;
	const message =
		item.kind === "group"
			? item.group.messages[item.group.messages.length - 1]
			: item.kind === "message"
				? item.message
				: undefined;
	return message ? { id: message.id, createdAt: message.createdAt } : null;
};

/**
 * True when the operator just sent a message from this browser (an optimistic
 * `local-…` outbound row became the newest row). Sending always brings the
 * thread back to the bottom, like WhatsApp.
 */
export const hasNewLocalOutboundMessage = (
	previous: readonly MessageRenderItem[],
	next: readonly MessageRenderItem[],
): boolean => {
	const latest = latestMessageOf(next);
	if (!latest) return false;
	// A sent photo can join the previous photos' group row, so look at the
	// newest message inside the row, not only at plain message rows.
	const message =
		latest.kind === "group"
			? latest.group.messages[latest.group.messages.length - 1]
			: latest.kind === "message"
				? latest.message
				: undefined;
	if (!message || message.direction !== "outbound") return false;
	if (!message.id.startsWith(LOCAL_MESSAGE_ID_PREFIX)) return false;
	return getLatestThreadMessage(previous)?.id !== message.id;
};

/**
 * True for the list-row preview a cold open paints first: at most one
 * message row. When the full window replaces it, nothing on screen needs to
 * stay put, so it is a reset rather than a prepend.
 */
export const isThreadPreview = (
	items: readonly MessageRenderItem[],
): boolean => {
	let messageRows = 0;
	for (const item of items) {
		if (isMessageRow(item)) messageRows += 1;
		if (messageRows > 1) return false;
	}
	return true;
};

/**
 * Virtuoso `firstItemIndex` shift for an update: rows inserted above (or
 * removed from above) the first shared message row. Zero when the previous
 * list was only the preview: shifting there made Virtuoso keep the preview
 * row in view and slide a search hit or restored row off to the bottom.
 */
export const resolveFirstItemIndexShift = (
	previous: readonly MessageRenderItem[],
	next: readonly MessageRenderItem[],
): number =>
	isThreadPreview(previous) ? 0 : resolvePrependedItemCount(previous, next);

const toTimestamp = (value: string): number => {
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};

/**
 * Incoming messages newer than the watermark: the count on the
 * scroll-to-bottom badge (WhatsApp counts unread incoming messages too).
 * Walks back from the newest row and stops at the watermark message. If that
 * message is gone (an optimistic row replaced by its server copy), falls back
 * to comparing timestamps. Outbound rows are never counted, so the server copy
 * of the operator's own message is not "1 new message".
 */
export const countMessagesAfter = (
	items: readonly MessageRenderItem[],
	lastSeen: InboxThreadLastSeenMessage | null,
): number => {
	if (!lastSeen) return 0;
	const lastSeenAt = toTimestamp(lastSeen.createdAt);
	let count = 0;
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index];
		const messages =
			item.kind === "group"
				? item.group.messages
				: item.kind === "message"
					? [item.message]
					: [];
		for (let m = messages.length - 1; m >= 0; m -= 1) {
			const message = messages[m];
			if (message.id === lastSeen.id) return count;
			if (toTimestamp(message.createdAt) <= lastSeenAt) return count;
			if (message.direction === "inbound") count += 1;
		}
	}
	return count;
};
