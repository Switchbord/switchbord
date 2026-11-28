"use client";

import { useTranslations } from "next-intl";
import {
	type ReactNode,
	useCallback,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import {
	type InboxThreadLastSeenMessage,
	type InboxThreadScrollPosition,
	useInboxThreadScrollStore,
} from "@/stores/inbox-thread-scroll-store";
import type { MessageRenderItem } from "./media-grouping";
import {
	countMessagesAfter,
	getLatestThreadMessage,
	getThreadItemKey,
	getThreadViewportAnchor,
	hasNewLocalOutboundMessage,
	isWithinBottomThreshold,
	NEAR_BOTTOM_THRESHOLD_PX,
	resolveFollowOutput,
	resolvePrependedItemCount,
	resolveThreadInitialLocation,
	THREAD_FIRST_ITEM_INDEX_BASE,
	type ThreadViewportAnchor,
} from "./scroll-helpers";
import { ThreadScrollToBottomButton } from "./thread-scroll-to-bottom-button";

const THREAD_INCREASE_VIEWPORT_BY = { top: 800, bottom: 800 } as const;

/**
 * While a programmatic smooth scroll to the bottom runs, ignore scroll events
 * that would mark the operator as "scrolled up" (Virtuoso can nudge the
 * position while it measures rows on the way down).
 */
const SMOOTH_SCROLL_GUARD_MS = 1_000;

/**
 * After mount, scroll events come from Virtuoso moving the list to its start
 * position (with retries for up to 1.2s), not from the operator. They are
 * ignored until the operator touches, wheels, clicks or types in the list, or
 * this long has passed.
 */
const INITIAL_SETTLE_MS = 1_500;
const USER_SCROLL_INTENT_EVENTS = [
	"wheel",
	"touchstart",
	"pointerdown",
	"keydown",
] as const;

/** Sub-pixel scroll positions: "at the very bottom" within this many px. */
const BOTTOM_EDGE_TOLERANCE_PX = 4;

/**
 * A remembered row may be missing from the first frame (a one-row list
 * preview). Retry the restore on the next few thread updates that arrive
 * shortly after opening, then give up and stay on the latest message.
 */
const MAX_PENDING_RESTORE_ATTEMPTS = 3;
const PENDING_RESTORE_WINDOW_MS = 5_000;

const computeThreadItemKey = (_index: number, item: MessageRenderItem) =>
	getThreadItemKey(item);

interface ThreadListContext {
	readonly edgeSpacerClassName?: string;
}

/** Top/bottom padding inside the scroller (Virtuoso Header/Footer). */
const ThreadEdgeSpacer = ({ context }: { context?: ThreadListContext }) =>
	context?.edgeSpacerClassName ? (
		<div aria-hidden="true" className={context.edgeSpacerClassName} />
	) : null;

const THREAD_EDGE_SPACER_COMPONENTS = {
	Header: ThreadEdgeSpacer,
	Footer: ThreadEdgeSpacer,
};

export interface InboxThreadMessageListProps {
	/**
	 * The conversation shown. The workspace mounts one list per conversation
	 * (`key={conversationId}`), so the Virtuoso instance, its measured row
	 * sizes and its scroller are never shared between chats.
	 */
	readonly conversationId: string;
	readonly items: readonly MessageRenderItem[];
	readonly renderItem: (item: MessageRenderItem) => ReactNode;
	/** Row to center for a message-search hit, or null. */
	readonly searchAnchorIndex?: number | null;
	readonly onSearchAnchorHandled?: () => void;
	/**
	 * Padding above the first and below the last row, inside the scroller
	 * (the mobile thread's `p-3`). Desktop rows carry their own padding.
	 */
	readonly edgeSpacerClassName?: string;
	/** Position overrides for the floating scroll-to-bottom button. */
	readonly scrollButtonClassName?: string;
}

/**
 * Virtualized message thread with WhatsApp-like scrolling:
 *  - opens on the latest message, or on the row the operator was reading
 *    when they last left this conversation (session memory, per id);
 *  - follows new messages while the operator is at the bottom, and never
 *    moves while they are reading history;
 *  - keeps the visible rows in place when older rows are prepended;
 *  - shows a round "scroll to bottom" button with a new-message count while
 *    scrolled up.
 *
 * Scroll state lives in refs. The only React state is the button's
 * visibility and its watermark, and the Virtuoso element is memoized, so a
 * scroll never re-renders the rows or the workspace.
 */
export const InboxThreadMessageList = ({
	conversationId,
	items,
	renderItem,
	searchAnchorIndex = null,
	onSearchAnchorHandled,
	edgeSpacerClassName,
	scrollButtonClassName,
}: InboxThreadMessageListProps) => {
	const t = useTranslations("inbox.workspace.scrollToBottom");
	const virtuosoRef = useRef<VirtuosoHandle | null>(null);
	const scrollerRef = useRef<HTMLElement | null>(null);
	const detachScrollListenerRef = useRef<(() => void) | null>(null);

	// Decided once per mount: remembered row, search hit, or latest message.
	const [initial] = useState(() => {
		const remembered =
			useInboxThreadScrollStore.getState().positions[conversationId] ?? null;
		return {
			...resolveThreadInitialLocation({
				items,
				remembered,
				searchAnchorIndex,
			}),
			remembered,
			mountedAt: Date.now(),
		};
	});

	const awayRef = useRef(initial.startsAwayFromBottom);
	const [away, setAway] = useState(initial.startsAwayFromBottom);
	const initialLastSeen: InboxThreadLastSeenMessage | null =
		initial.restored?.lastSeen ??
		(initial.startsAwayFromBottom ? getLatestThreadMessage(items) : null);
	const lastSeenRef = useRef(initialLastSeen);
	const [lastSeen, setLastSeen] = useState(initialLastSeen);
	const anchorRef = useRef<ThreadViewportAnchor | null>(
		initial.restored
			? {
					key: initial.restored.anchorKey,
					offset: initial.restored.anchorOffset,
				}
			: null,
	);
	const pendingRestoreRef = useRef<InboxThreadScrollPosition | null>(
		initial.remembered && !initial.restored && !initial.startsAwayFromBottom
			? initial.remembered
			: null,
	);
	const pendingRestoreAttemptsRef = useRef(0);
	const pendingInitialSearchRef = useRef(
		initial.startsAwayFromBottom && !initial.restored,
	);
	const sawScrollRef = useRef(false);
	const userInteractedRef = useRef(false);
	// Exactly at the bottom (not just within the "near" threshold).
	const atBottomEdgeRef = useRef(!initial.startsAwayFromBottom);
	const lastScrollTopRef = useRef(0);
	const suppressAwayUntilRef = useRef(0);
	const anchorFrameRef = useRef(0);
	const itemsRef = useRef(items);
	const previousItemsRef = useRef(items);
	const onSearchAnchorHandledRef = useRef(onSearchAnchorHandled);
	useLayoutEffect(() => {
		onSearchAnchorHandledRef.current = onSearchAnchorHandled;
	});

	// Virtuoso `firstItemIndex`: decreases by the number of rows prepended
	// above the first shared message row so the visible rows stay put.
	// Derived from the previous render's items (React's "store information
	// from previous renders" pattern), so data and index change together.
	const [shift, setShift] = useState(() => ({
		items,
		firstItemIndex: THREAD_FIRST_ITEM_INDEX_BASE,
	}));
	let firstItemIndex = shift.firstItemIndex;
	if (shift.items !== items) {
		firstItemIndex = Math.max(
			0,
			shift.firstItemIndex - resolvePrependedItemCount(shift.items, items),
		);
		setShift({ items, firstItemIndex });
	}

	const pinToBottom = useCallback(() => {
		anchorRef.current = null;
		if (awayRef.current) {
			awayRef.current = false;
			setAway(false);
		}
		if (lastSeenRef.current) {
			lastSeenRef.current = null;
			setLastSeen(null);
		}
	}, []);

	const leaveBottom = useCallback(
		(watermark: InboxThreadLastSeenMessage | null) => {
			atBottomEdgeRef.current = false;
			if (!awayRef.current) {
				awayRef.current = true;
				setAway(true);
			}
			lastSeenRef.current = watermark;
			setLastSeen(watermark);
		},
		[],
	);

	const captureAnchorSoon = useCallback(() => {
		if (anchorFrameRef.current) return;
		anchorFrameRef.current = requestAnimationFrame(() => {
			anchorFrameRef.current = 0;
			const element = scrollerRef.current;
			if (!element || !awayRef.current) return;
			anchorRef.current = getThreadViewportAnchor(element) ?? anchorRef.current;
		});
	}, []);

	const handleScroll = useCallback(() => {
		const element = scrollerRef.current;
		if (!element) return;
		const scrollTop = element.scrollTop;
		const previousScrollTop = lastScrollTopRef.current;
		lastScrollTopRef.current = scrollTop;
		if (
			!userInteractedRef.current &&
			Date.now() - initial.mountedAt < INITIAL_SETTLE_MS
		) {
			// Virtuoso is still placing the list where it opened. Its first
			// passes use estimated row heights (one landed 28px from the
			// "bottom" of a half-measured list), so they say nothing about where
			// the operator is.
			return;
		}
		sawScrollRef.current = true;
		const metrics = {
			scrollTop,
			scrollHeight: element.scrollHeight,
			clientHeight: element.clientHeight,
		};
		atBottomEdgeRef.current = isWithinBottomThreshold(
			metrics,
			BOTTOM_EDGE_TOLERANCE_PX,
		);
		if (isWithinBottomThreshold(metrics)) {
			suppressAwayUntilRef.current = 0;
			pinToBottom();
			return;
		}
		if (!awayRef.current) {
			// While pinned, only a scroll UP leaves the bottom. Content growing
			// below the operator, a smooth follow and Virtuoso's own initial
			// positioning all move the viewport down.
			if (scrollTop >= previousScrollTop) return;
			if (Date.now() < suppressAwayUntilRef.current) return;
			pendingRestoreRef.current = null;
			leaveBottom(getLatestThreadMessage(itemsRef.current));
		}
		captureAnchorSoon();
	}, [captureAnchorSoon, initial.mountedAt, leaveBottom, pinToBottom]);

	const markUserInteraction = useCallback(() => {
		userInteractedRef.current = true;
	}, []);

	const attachScrollListener = useCallback(
		(element: HTMLElement) => {
			detachScrollListenerRef.current?.();
			element.addEventListener("scroll", handleScroll, { passive: true });
			for (const type of USER_SCROLL_INTENT_EVENTS) {
				element.addEventListener(type, markUserInteraction, { passive: true });
			}
			lastScrollTopRef.current = element.scrollTop;
			detachScrollListenerRef.current = () => {
				element.removeEventListener("scroll", handleScroll);
				for (const type of USER_SCROLL_INTENT_EVENTS) {
					element.removeEventListener(type, markUserInteraction);
				}
				detachScrollListenerRef.current = null;
			};
		},
		[handleScroll, markUserInteraction],
	);

	const handleScrollerRef = useCallback(
		(node: HTMLElement | Window | null) => {
			const element = node instanceof HTMLElement ? node : null;
			if (element === scrollerRef.current && detachScrollListenerRef.current)
				return;
			detachScrollListenerRef.current?.();
			scrollerRef.current = element;
			if (element) attachScrollListener(element);
		},
		[attachScrollListener],
	);

	// Mount / unmount: remember where the operator left this conversation.
	useLayoutEffect(() => {
		// StrictMode runs cleanup + setup once on mount: re-attach.
		if (scrollerRef.current && !detachScrollListenerRef.current) {
			attachScrollListener(scrollerRef.current);
		}
		return () => {
			cancelAnimationFrame(anchorFrameRef.current);
			anchorFrameRef.current = 0;
			detachScrollListenerRef.current?.();
			const store = useInboxThreadScrollStore.getState();
			if (!awayRef.current) {
				store.forgetThreadScrollPosition(conversationId);
				return;
			}
			// No scroll since mount (StrictMode's synthetic unmount, or an
			// immediate switch): keep whatever was remembered before.
			if (!sawScrollRef.current) return;
			const element = scrollerRef.current;
			const anchor =
				(element ? getThreadViewportAnchor(element) : null) ??
				anchorRef.current;
			if (!anchor) return;
			store.rememberThreadScrollPosition(conversationId, {
				anchorKey: anchor.key,
				anchorOffset: anchor.offset,
				lastSeen: lastSeenRef.current,
			});
		};
	}, [attachScrollListener, conversationId]);

	// Thread updates after mount: new messages, history materializing above.
	useLayoutEffect(() => {
		const previous = previousItemsRef.current;
		previousItemsRef.current = items;
		itemsRef.current = items;
		if (previous === items) return;
		const handle = virtuosoRef.current;
		if (!handle) return;

		const pending = pendingRestoreRef.current;
		if (pending && Date.now() - initial.mountedAt > PENDING_RESTORE_WINDOW_MS) {
			pendingRestoreRef.current = null;
		} else if (pending) {
			const index = items.findIndex(
				(item) => getThreadItemKey(item) === pending.anchorKey,
			);
			pendingRestoreAttemptsRef.current += 1;
			if (index >= 0) {
				pendingRestoreRef.current = null;
				leaveBottom(pending.lastSeen);
				handle.scrollToIndex({
					index,
					align: "start",
					offset: Math.max(0, -pending.anchorOffset),
					behavior: "auto",
				});
				return;
			}
			if (pendingRestoreAttemptsRef.current >= MAX_PENDING_RESTORE_ATTEMPTS) {
				pendingRestoreRef.current = null;
			}
		}

		if (awayRef.current) {
			// Sending from this browser returns to the bottom (WhatsApp does
			// the same). Anything else — incoming messages, teammates' replies,
			// late media — waits behind the button; `firstItemIndex` keeps the
			// reading position when older rows are prepended.
			if (hasNewLocalOutboundMessage(previous, items)) {
				suppressAwayUntilRef.current = Date.now() + SMOOTH_SCROLL_GUARD_MS;
				pinToBottom();
				handle.scrollToIndex({
					index: "LAST",
					align: "end",
					behavior: "smooth",
				});
			}
			return;
		}

		// Pinned. Appended messages are followed by Virtuoso (`followOutput`).
		// When history lands above instead (the one-row preview growing into
		// the full window), jump straight back to the latest message rather
		// than animating through the whole thread.
		if (resolvePrependedItemCount(previous, items) !== 0) {
			handle.scrollToIndex({ index: "LAST", align: "end", behavior: "auto" });
		}
	}, [initial.mountedAt, items, leaveBottom, pinToBottom]);

	// Message-search hits.
	useLayoutEffect(() => {
		if (typeof searchAnchorIndex !== "number") return;
		if (pendingInitialSearchRef.current) {
			// Already applied through `initialTopMostItemIndex`.
			pendingInitialSearchRef.current = false;
		} else {
			virtuosoRef.current?.scrollToIndex({
				index: searchAnchorIndex,
				align: "center",
				behavior: "auto",
			});
			pendingRestoreRef.current = null;
			leaveBottom(getLatestThreadMessage(itemsRef.current));
		}
		onSearchAnchorHandledRef.current?.();
	}, [leaveBottom, searchAnchorIndex]);

	const followOutput = useCallback(
		() => resolveFollowOutput(!awayRef.current),
		[],
	);

	// A row that grows after it was followed (an image or video finishing
	// loading) pushes the latest message below the fold without a scroll
	// event, and Virtuoso only re-follows growth within 100 ms of the append.
	// Re-pin when the operator was sitting right at the bottom edge; someone
	// who nudged a little up (still "near" the bottom) is left alone.
	const handleTotalListHeightChanged = useCallback(() => {
		if (awayRef.current || !atBottomEdgeRef.current) return;
		virtuosoRef.current?.scrollToIndex({
			index: "LAST",
			align: "end",
			behavior: "auto",
		});
	}, []);

	const itemContent = useCallback(
		(_index: number, item: MessageRenderItem) => (
			// `flow-root` keeps child margins (the date separator's `my-3`)
			// inside the row, so Virtuoso measures the row's real height. A
			// collapsed margin escapes the measurement, and every separator then
			// put "scroll to the latest message" 24px short.
			<div className="flow-root" data-thread-item-key={getThreadItemKey(item)}>
				{renderItem(item)}
			</div>
		),
		[renderItem],
	);

	const listContext = useMemo<ThreadListContext>(
		() => ({ edgeSpacerClassName }),
		[edgeSpacerClassName],
	);

	const list = useMemo(
		() => (
			<Virtuoso
				ref={virtuosoRef}
				className="h-full"
				data={items}
				firstItemIndex={firstItemIndex}
				computeItemKey={computeThreadItemKey}
				initialTopMostItemIndex={initial.location}
				followOutput={followOutput}
				atBottomThreshold={NEAR_BOTTOM_THRESHOLD_PX}
				increaseViewportBy={THREAD_INCREASE_VIEWPORT_BY}
				itemContent={itemContent}
				scrollerRef={handleScrollerRef}
				totalListHeightChanged={handleTotalListHeightChanged}
				// Never pass `components={undefined}`: Virtuoso reads keys off the
				// prop and throws on an explicit undefined.
				{...(edgeSpacerClassName
					? { components: THREAD_EDGE_SPACER_COMPONENTS }
					: {})}
				context={listContext}
			/>
		),
		[
			firstItemIndex,
			followOutput,
			handleScrollerRef,
			handleTotalListHeightChanged,
			edgeSpacerClassName,
			listContext,
			initial.location,
			itemContent,
			items,
		],
	);

	const unseenCount = useMemo(
		() => (away ? countMessagesAfter(items, lastSeen) : 0),
		[away, items, lastSeen],
	);

	const scrollToLatest = useCallback(() => {
		suppressAwayUntilRef.current = Date.now() + SMOOTH_SCROLL_GUARD_MS;
		pendingRestoreRef.current = null;
		pinToBottom();
		virtuosoRef.current?.scrollToIndex({
			index: "LAST",
			align: "end",
			behavior: "smooth",
		});
	}, [pinToBottom]);

	return (
		<>
			{list}
			{away ? (
				<ThreadScrollToBottomButton
					className={scrollButtonClassName}
					count={unseenCount}
					label={
						unseenCount > 0
							? t("labelWithCount", { count: unseenCount })
							: t("label")
					}
					onClick={scrollToLatest}
				/>
			) : null}
		</>
	);
};
