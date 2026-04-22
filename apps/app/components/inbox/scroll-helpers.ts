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
