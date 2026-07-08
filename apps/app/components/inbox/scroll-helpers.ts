// ---------------------------------------------------------------------------
// Scroll helpers (BORD-344)
// ---------------------------------------------------------------------------
// Pure helpers for the smart-auto-scroll decision used by the inbox message
// pane. Split out so we can unit-test the "within 120px of the bottom" rule
// without rendering the whole workspace.
// ---------------------------------------------------------------------------

export const NEAR_BOTTOM_THRESHOLD_PX = 120;

export interface ScrollViewportMetrics {
	readonly scrollTop: number;
	readonly scrollHeight: number;
	readonly clientHeight: number;
}

export type MessagePaneScrollIntent = "bottom" | "preserve" | "restore";

export type VirtualizedScrollCommand =
	| { readonly align: "end"; readonly index: "LAST" }
	| { readonly align: "start"; readonly index: number };

export interface MessagePaneScrollIntentInput {
	readonly previousConversationId: string | null;
	readonly currentConversationId: string | null;
	readonly previousMessageCount: number;
	readonly currentMessageCount: number;
	readonly latestMessageDirection?: "inbound" | "outbound" | null;
	readonly hasRememberedScrollPosition: boolean;
	readonly viewportMetrics?: ScrollViewportMetrics | null;
}

/**
 * Returns true when the viewport is within NEAR_BOTTOM_THRESHOLD_PX of the
 * bottom edge. Used to decide whether to auto-stick a new inbound message to
 * the bottom, or preserve the operator's scroll position.
 */
export const isWithinBottomThreshold = (
	metrics: ScrollViewportMetrics,
	threshold: number = NEAR_BOTTOM_THRESHOLD_PX,
): boolean => {
	const distanceFromBottom =
		metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
	return distanceFromBottom <= threshold;
};

export const resolveMessagePaneScrollIntent = ({
	previousConversationId,
	currentConversationId,
	previousMessageCount,
	currentMessageCount,
	latestMessageDirection,
	hasRememberedScrollPosition,
	viewportMetrics,
}: MessagePaneScrollIntentInput): MessagePaneScrollIntent => {
	if (!currentConversationId) return "preserve";
	if (previousConversationId !== currentConversationId) {
		return hasRememberedScrollPosition ? "restore" : "bottom";
	}

	if (currentMessageCount <= previousMessageCount) {
		return "preserve";
	}

	const initialMaterialization =
		previousMessageCount <= 1 && currentMessageCount > previousMessageCount;
	if (initialMaterialization && !hasRememberedScrollPosition) {
		return "bottom";
	}

	if (latestMessageDirection === "outbound") {
		return "bottom";
	}
	if (!viewportMetrics || isWithinBottomThreshold(viewportMetrics)) {
		return "bottom";
	}
	return "preserve";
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

export const resolveVirtualizedScrollCommand = ({
	intent,
	rememberedIndex,
}: {
	readonly intent: MessagePaneScrollIntent;
	readonly rememberedIndex?: number;
}): VirtualizedScrollCommand | null => {
	if (intent === "bottom") return { index: "LAST", align: "end" };
	if (intent === "restore" && typeof rememberedIndex === "number") {
		return { index: Math.max(0, Math.floor(rememberedIndex)), align: "start" };
	}
	return null;
};

/**
 * react-virtuoso `followOutput` gate (BORD-344 scroll-anchor).
 *
 * `followOutput` is invoked by Virtuoso whenever the item set OR an existing
 * item's measured size changes — which includes a late media load (e.g. an
 * outbound template header image swapping from opacity-0/absolute skeleton to
 * an in-flow <img>, growing the bubble). Passing a static `"smooth"` makes
 * Virtuoso re-anchor to the bottom on EVERY such growth, yanking the pane back
 * down/up to the changed message even when the operator has deliberately
 * scrolled away.
 *
 * By returning `false` when the operator is not pinned near the bottom, a late
 * image load can no longer steal their scroll position; only when they are
 * already at the bottom do we keep sticking.
 */
export const resolveFollowOutput = (isAtBottom: boolean): "smooth" | false =>
	isAtBottom ? "smooth" : false;
