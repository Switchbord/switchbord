"use client";

import { useTranslations } from "next-intl";
import {
	type MouseEvent,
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
	resolveFirstItemIndexShift,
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
 * Positioning windows. After mount, and after a search or restore jump,
 * scroll events come from Virtuoso moving the list (with retries for up to
 * 1.2s), not from the operator. They are ignored until the operator acts on
 * the list, or the window closes; then the state is reconciled once from the
 * scroller's metrics.
 */
const INITIAL_SETTLE_MS = 1_500;
const JUMP_SETTLE_MS = 1_200;
const LIST_INTERACTION_EVENTS = [
	"wheel",
	"touchstart",
	"pointerdown",
	"focusin",
] as const;
/** Keys that scroll a focused list or the page. */
const SCROLL_KEYS = new Set([
	"ArrowDown",
	"ArrowUp",
	"End",
	"Home",
	"PageDown",
	"PageUp",
	" ",
]);

/**
 * A scroll key on <body> right after a chat opens is the tail of whatever the
 * operator was doing (holding ↓ in the conversation list), not a scroll of
 * the thread.
 */
const PAGE_KEY_IGNORE_AFTER_OPEN_MS = 150;

/** Sub-pixel scroll positions: "at the very bottom" within this many px. */
const BOTTOM_EDGE_TOLERANCE_PX = 4;

/**
 * Scroll-to-bottom jumps further than this many screens are instant:
 * smooth-scrolling a long virtualized thread takes seconds (about 2s for 200
 * rows, about 8s for 1000).
 */
const SMOOTH_JUMP_MAX_VIEWPORTS = 3;

/**
 * A remembered row may be missing from the first frame (a one-row list
 * preview). Retry the restore on the next few thread updates that arrive
 * shortly after opening, then give up and stay on the latest message.
 */
const MAX_PENDING_RESTORE_ATTEMPTS = 3;
const PENDING_RESTORE_WINDOW_MS = 5_000;

const computeThreadItemKey = (_index: number, item: MessageRenderItem) =>
	getThreadItemKey(item);

/** Smooth for short trips to the bottom, instant for long ones. */
const jumpBehavior = (element: HTMLElement | null): "auto" | "smooth" => {
	if (!element) return "smooth";
	const distance =
		element.scrollHeight - element.scrollTop - element.clientHeight;
	return distance > element.clientHeight * SMOOTH_JUMP_MAX_VIEWPORTS
		? "auto"
		: "smooth";
};

const isEditableTarget = (target: EventTarget | null): boolean =>
	target instanceof HTMLElement &&
	(target.isContentEditable ||
		target.tagName === "INPUT" ||
		target.tagName === "TEXTAREA" ||
		target.tagName === "SELECT");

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

interface PositioningWindow {
	readonly kind: "open" | "jump";
	readonly startedAt: number;
	readonly until: number;
}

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
	// Exactly at the bottom (not just within the "near" threshold).
	const atBottomEdgeRef = useRef(!initial.startsAwayFromBottom);
	const lastScrollTopRef = useRef(0);
	const suppressAwayUntilRef = useRef(0);
	const anchorFrameRef = useRef(0);
	const positioningRef = useRef<PositioningWindow>({
		kind: "open",
		startedAt: initial.mountedAt,
		until: initial.mountedAt + INITIAL_SETTLE_MS,
	});
	const lastInteractionAtRef = useRef(Number.NEGATIVE_INFINITY);
	const pointerOverThreadRef = useRef(false);
	const pointerDownInThreadRef = useRef(false);
	const reconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const itemsRef = useRef(items);
	const previousItemsRef = useRef(items);
	const onSearchAnchorHandledRef = useRef(onSearchAnchorHandled);
	useLayoutEffect(() => {
		onSearchAnchorHandledRef.current = onSearchAnchorHandled;
	});

	// Virtuoso `firstItemIndex`: decreases by the number of rows prepended
	// above the first shared message row so the visible rows stay put. Not
	// shifted when the previous list was the one-row preview (nothing to keep
	// in place). Derived from the previous render's items (React's "store
	// information from previous renders" pattern), so data and index change
	// together.
	const [shift, setShift] = useState(() => ({
		items,
		firstItemIndex: THREAD_FIRST_ITEM_INDEX_BASE,
	}));
	let firstItemIndex = shift.firstItemIndex;
	if (shift.items !== items) {
		firstItemIndex = Math.max(
			0,
			shift.firstItemIndex - resolveFirstItemIndexShift(shift.items, items),
		);
		setShift({ items, firstItemIndex });
	}

	// A search hit or remembered row is about to be applied in this commit.
	// Virtuoso decides whether to follow output in its own layout effect,
	// before ours run, so this is noted during render (idempotent).
	const jumpPlannedRef = useRef(false);
	jumpPlannedRef.current =
		typeof searchAnchorIndex === "number" ||
		(pendingRestoreRef.current !== null &&
			items.some(
				(item) =>
					getThreadItemKey(item) === pendingRestoreRef.current?.anchorKey,
			));

	const isPositioning = useCallback(() => {
		const current = positioningRef.current;
		return (
			Date.now() < current.until &&
			lastInteractionAtRef.current < current.startedAt
		);
	}, []);

	const isJumping = useCallback(
		() => isPositioning() && positioningRef.current.kind === "jump",
		[isPositioning],
	);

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

	// When a positioning window closes, read where the list really is once:
	// anything that scrolled it meanwhile (assistive technology, focus moving
	// to an off-screen row) produced no event we act on.
	const reconcileFromMetrics = useCallback(() => {
		reconcileTimerRef.current = null;
		const element = scrollerRef.current;
		if (!element || isPositioning()) return;
		// A requested trip to the bottom (button, own send) is still running;
		// its own scroll events settle the state.
		if (Date.now() < suppressAwayUntilRef.current) return;
		const metrics = {
			scrollTop: element.scrollTop,
			scrollHeight: element.scrollHeight,
			clientHeight: element.clientHeight,
		};
		lastScrollTopRef.current = metrics.scrollTop;
		const atEdge = isWithinBottomThreshold(metrics, BOTTOM_EDGE_TOLERANCE_PX);
		atBottomEdgeRef.current = atEdge;
		if (isWithinBottomThreshold(metrics)) {
			pinToBottom();
			// Near the bottom counts as pinned, so show the latest message in
			// full (a message that arrived during the window could otherwise sit
			// cut off below the fold with no button).
			if (!atEdge) {
				virtuosoRef.current?.scrollToIndex({
					index: "LAST",
					align: "end",
					behavior: "auto",
				});
			}
			return;
		}
		if (!awayRef.current) {
			pendingRestoreRef.current = null;
			leaveBottom(getLatestThreadMessage(itemsRef.current));
		}
		sawScrollRef.current = true;
		anchorRef.current = getThreadViewportAnchor(element) ?? anchorRef.current;
	}, [isPositioning, leaveBottom, pinToBottom]);

	const scheduleReconcile = useCallback(
		(delayMs: number) => {
			if (reconcileTimerRef.current) clearTimeout(reconcileTimerRef.current);
			reconcileTimerRef.current = setTimeout(reconcileFromMetrics, delayMs);
		},
		[reconcileFromMetrics],
	);

	const startJumpWindow = useCallback(() => {
		const now = Date.now();
		positioningRef.current = {
			kind: "jump",
			startedAt: now,
			until: now + JUMP_SETTLE_MS,
		};
		scheduleReconcile(JUMP_SETTLE_MS);
	}, [scheduleReconcile]);

	// The operator asked for the bottom (button, own send): any open
	// positioning window ends now, so new messages are followed again. This
	// must not depend on focus events: Safari does not focus a clicked button.
	const endPositioningWindow = useCallback(() => {
		const now = Date.now();
		positioningRef.current = { ...positioningRef.current, until: now };
		lastInteractionAtRef.current = now;
		if (reconcileTimerRef.current) clearTimeout(reconcileTimerRef.current);
		reconcileTimerRef.current = null;
	}, []);

	const handleScroll = useCallback(() => {
		const element = scrollerRef.current;
		if (!element) return;
		const scrollTop = element.scrollTop;
		const previousScrollTop = lastScrollTopRef.current;
		lastScrollTopRef.current = scrollTop;
		// Virtuoso is still placing the list (on open, or for a search or
		// restore jump). Its first passes use estimated row heights (one landed
		// 28px from the "bottom" of a half-measured list), so they say nothing
		// about where the operator is.
		if (isPositioning()) return;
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
			// below the operator and a smooth follow both move the viewport down.
			if (scrollTop >= previousScrollTop) return;
			if (Date.now() < suppressAwayUntilRef.current) return;
			pendingRestoreRef.current = null;
			leaveBottom(getLatestThreadMessage(itemsRef.current));
		}
		captureAnchorSoon();
	}, [captureAnchorSoon, isPositioning, leaveBottom, pinToBottom]);

	const markUserInteraction = useCallback(() => {
		lastInteractionAtRef.current = Date.now();
	}, []);

	const attachScrollListener = useCallback(
		(element: HTMLElement) => {
			detachScrollListenerRef.current?.();
			element.addEventListener("scroll", handleScroll, { passive: true });
			for (const type of LIST_INTERACTION_EVENTS) {
				element.addEventListener(type, markUserInteraction, { passive: true });
			}
			const onPointerEnter = () => {
				pointerOverThreadRef.current = true;
			};
			const onPointerLeave = () => {
				pointerOverThreadRef.current = false;
			};
			element.addEventListener("pointerenter", onPointerEnter);
			element.addEventListener("pointerleave", onPointerLeave);
			lastScrollTopRef.current = element.scrollTop;
			detachScrollListenerRef.current = () => {
				element.removeEventListener("scroll", handleScroll);
				for (const type of LIST_INTERACTION_EVENTS) {
					element.removeEventListener(type, markUserInteraction);
				}
				element.removeEventListener("pointerenter", onPointerEnter);
				element.removeEventListener("pointerleave", onPointerLeave);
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

	// Mount / unmount: positioning window, keyboard, and remembering where
	// the operator left this conversation.
	useLayoutEffect(() => {
		// StrictMode runs cleanup + setup once on mount: re-attach.
		if (scrollerRef.current && !detachScrollListenerRef.current) {
			attachScrollListener(scrollerRef.current);
		}
		const remaining = positioningRef.current.until - Date.now();
		scheduleReconcile(Math.max(0, remaining));
		// Keyboard scrolling can target a focused row or, with focus on the
		// page, whichever list the pointer last used. So scroll keys count when
		// they come from inside the thread, or from <body> while the pointer is
		// over (or last went down in) the thread. A key held down elsewhere, for
		// example at the end of the conversation list, does not.
		const onPointerDown = (event: PointerEvent) => {
			const element = scrollerRef.current;
			pointerDownInThreadRef.current =
				element !== null &&
				event.target instanceof Node &&
				element.contains(event.target);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (!SCROLL_KEYS.has(event.key) || isEditableTarget(event.target)) {
				return;
			}
			const element = scrollerRef.current;
			const target = event.target;
			const inThread =
				element !== null && target instanceof Node && element.contains(target);
			const onPage =
				target === document.body || target === document.documentElement;
			const pointerInThread =
				pointerOverThreadRef.current || pointerDownInThreadRef.current;
			if (
				inThread ||
				(onPage &&
					pointerInThread &&
					Date.now() - initial.mountedAt >= PAGE_KEY_IGNORE_AFTER_OPEN_MS)
			) {
				markUserInteraction();
			}
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
			if (reconcileTimerRef.current) clearTimeout(reconcileTimerRef.current);
			reconcileTimerRef.current = null;
			cancelAnimationFrame(anchorFrameRef.current);
			anchorFrameRef.current = 0;
			detachScrollListenerRef.current?.();
			const store = useInboxThreadScrollStore.getState();
			// A remembered row not applied yet (still waiting for the full
			// window): keep it for next time instead of forgetting it.
			if (pendingRestoreRef.current) return;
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
	}, [
		attachScrollListener,
		conversationId,
		initial.mountedAt,
		markUserInteraction,
		scheduleReconcile,
	]);

	// Message-search hits. Runs before the thread-update effect below so a
	// hit that arrives with the full window wins over "stay at the bottom".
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
			startJumpWindow();
		}
		onSearchAnchorHandledRef.current?.();
	}, [leaveBottom, searchAnchorIndex, startJumpWindow]);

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
				startJumpWindow();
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
				endPositioningWindow();
				suppressAwayUntilRef.current = Date.now() + SMOOTH_SCROLL_GUARD_MS;
				pinToBottom();
				handle.scrollToIndex({
					index: "LAST",
					align: "end",
					behavior: jumpBehavior(scrollerRef.current),
				});
			}
			return;
		}

		// Pinned. Appended messages are followed by Virtuoso (`followOutput`).
		// When history lands above instead (the one-row preview growing into
		// the full window), jump straight back to the latest message rather
		// than animating through the whole thread.
		if (!isJumping() && resolvePrependedItemCount(previous, items) !== 0) {
			handle.scrollToIndex({ index: "LAST", align: "end", behavior: "auto" });
		}
	}, [
		endPositioningWindow,
		initial.mountedAt,
		isJumping,
		items,
		leaveBottom,
		pinToBottom,
		startJumpWindow,
	]);

	const followOutput = useCallback(
		() =>
			resolveFollowOutput(
				!awayRef.current && !jumpPlannedRef.current && !isJumping(),
			),
		[isJumping],
	);

	// A row that grows after it was followed (an image or video finishing
	// loading) pushes the latest message below the fold without a scroll
	// event, and Virtuoso only re-follows growth within 100 ms of the append.
	// Re-pin when the operator was sitting right at the bottom edge; someone
	// who nudged a little up (still "near" the bottom) is left alone, and so
	// is a search or restore jump that is still being placed.
	const handleTotalListHeightChanged = useCallback(() => {
		if (awayRef.current || !atBottomEdgeRef.current || isJumping()) return;
		virtuosoRef.current?.scrollToIndex({
			index: "LAST",
			align: "end",
			behavior: "auto",
		});
	}, [isJumping]);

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

	const scrollToLatest = useCallback(
		(event: MouseEvent<HTMLButtonElement>) => {
			const element = scrollerRef.current;
			// The button unmounts once the list is at the bottom. Hand focus to
			// the list (Virtuoso's scroller is focusable) so keyboard and screen
			// reader users do not land on <body>.
			if (element && document.activeElement === event.currentTarget) {
				element.focus({ preventScroll: true });
			}
			endPositioningWindow();
			suppressAwayUntilRef.current = Date.now() + SMOOTH_SCROLL_GUARD_MS;
			pendingRestoreRef.current = null;
			pinToBottom();
			virtuosoRef.current?.scrollToIndex({
				index: "LAST",
				align: "end",
				behavior: jumpBehavior(element),
			});
		},
		[endPositioningWindow, pinToBottom],
	);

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
