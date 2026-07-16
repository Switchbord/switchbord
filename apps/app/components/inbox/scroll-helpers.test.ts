import { describe, expect, it } from "vitest";
import {
	isWithinBottomThreshold,
	NEAR_BOTTOM_THRESHOLD_PX,
	resolveFollowOutput,
	resolveMessagePaneScrollIntent,
	resolveVirtualizedScrollCommand,
	shouldRenderVirtualizedThread,
} from "./scroll-helpers";

describe("isWithinBottomThreshold", () => {
	it("returns true when the viewport is at the very bottom", () => {
		expect(
			isWithinBottomThreshold({
				scrollTop: 900,
				scrollHeight: 1000,
				clientHeight: 100,
			}),
		).toBe(true);
	});

	it("returns true when within the 120px threshold by default", () => {
		expect(
			isWithinBottomThreshold({
				scrollTop: 800,
				scrollHeight: 1000,
				clientHeight: 100,
			}),
		).toBe(true);
	});

	it("returns false when scrolled further than the threshold", () => {
		expect(
			isWithinBottomThreshold({
				scrollTop: 500,
				scrollHeight: 1000,
				clientHeight: 100,
			}),
		).toBe(false);
	});

	it("respects a custom threshold", () => {
		expect(
			isWithinBottomThreshold(
				{
					scrollTop: 700,
					scrollHeight: 1000,
					clientHeight: 100,
				},
				250,
			),
		).toBe(true);
	});

	it("exposes a sensible default threshold", () => {
		expect(NEAR_BOTTOM_THRESHOLD_PX).toBeGreaterThan(0);
		expect(NEAR_BOTTOM_THRESHOLD_PX).toBeLessThan(500);
	});
});

describe("resolveMessagePaneScrollIntent", () => {
	it("defaults a newly selected conversation to the bottom", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "b",
				previousMessageCount: 10,
				currentMessageCount: 1,
				latestMessageDirection: "inbound",
				hasRememberedScrollPosition: false,
				viewportMetrics: {
					scrollTop: 0,
					scrollHeight: 2000,
					clientHeight: 400,
				},
			}),
		).toBe("bottom");
	});

	it("restores remembered conversation position instead of jumping to bottom", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "b",
				previousMessageCount: 10,
				currentMessageCount: 20,
				latestMessageDirection: "inbound",
				hasRememberedScrollPosition: true,
			}),
		).toBe("restore");
	});

	it("keeps bottom through preview-to-full initial materialization", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "a",
				previousMessageCount: 1,
				currentMessageCount: 24,
				latestMessageDirection: "inbound",
				hasRememberedScrollPosition: false,
				viewportMetrics: {
					scrollTop: 0,
					scrollHeight: 3000,
					clientHeight: 400,
				},
			}),
		).toBe("bottom");
	});

	// BORD-812 Step 5: first open materializes empty/preview (0–1) → the full
	// ordered window (N) as a single inflate of `threadMessages`. That must
	// resolve to "bottom" so the pane anchors on the newest message on the
	// first full frame (no top-fill reflow).
	it("anchors to bottom when empty/preview (0) is replaced by the full ordered window (N)", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "a",
				previousMessageCount: 0,
				currentMessageCount: 42,
				latestMessageDirection: "inbound",
				hasRememberedScrollPosition: false,
				viewportMetrics: null,
			}),
		).toBe("bottom");
	});

	it("anchors to bottom when the 1-row list preview materializes into the full ordered window", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "a",
				previousMessageCount: 1,
				currentMessageCount: 42,
				latestMessageDirection: "inbound",
				hasRememberedScrollPosition: false,
				viewportMetrics: null,
			}),
		).toBe("bottom");
	});

	// BORD-812 Step 5: a remembered scroll position on a DIFFERENT conversation
	// must still win over the initial-materialization bottom-snap — reopening
	// a thread the operator had scrolled up in restores their position rather
	// than yanking them to the bottom when the window rematerializes.
	it("restores remembered position instead of bottom on preview→full when a position is remembered", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "b",
				previousMessageCount: 0,
				currentMessageCount: 42,
				latestMessageDirection: "inbound",
				hasRememberedScrollPosition: true,
				viewportMetrics: null,
			}),
		).toBe("restore");
	});

	it("preserves history position for inbound messages when far from bottom", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "a",
				previousMessageCount: 24,
				currentMessageCount: 25,
				latestMessageDirection: "inbound",
				hasRememberedScrollPosition: false,
				viewportMetrics: {
					scrollTop: 0,
					scrollHeight: 3000,
					clientHeight: 400,
				},
			}),
		).toBe("preserve");
	});

	it("sticks outbound messages to the bottom", () => {
		expect(
			resolveMessagePaneScrollIntent({
				previousConversationId: "a",
				currentConversationId: "a",
				previousMessageCount: 24,
				currentMessageCount: 25,
				latestMessageDirection: "outbound",
				hasRememberedScrollPosition: false,
				viewportMetrics: {
					scrollTop: 0,
					scrollHeight: 3000,
					clientHeight: 400,
				},
			}),
		).toBe("bottom");
	});
});

describe("shouldRenderVirtualizedThread", () => {
	it("defers virtualization until after hydration", () => {
		expect(
			shouldRenderVirtualizedThread({
				mounted: false,
				renderItemCount: 9,
			}),
		).toBe(false);
		expect(
			shouldRenderVirtualizedThread({
				mounted: true,
				renderItemCount: 9,
			}),
		).toBe(true);
	});

	it("does not virtualize an empty thread", () => {
		expect(
			shouldRenderVirtualizedThread({
				mounted: true,
				renderItemCount: 0,
			}),
		).toBe(false);
	});
});

describe("resolveVirtualizedScrollCommand", () => {
	it("maps bottom intent to the virtualized last item", () => {
		expect(resolveVirtualizedScrollCommand({ intent: "bottom" })).toEqual({
			index: "LAST",
			align: "end",
		});
	});

	it("maps restore intent to a clamped remembered item index", () => {
		expect(
			resolveVirtualizedScrollCommand({
				intent: "restore",
				rememberedIndex: 12.8,
			}),
		).toEqual({ index: 12, align: "start" });
		expect(
			resolveVirtualizedScrollCommand({
				intent: "restore",
				rememberedIndex: -4,
			}),
		).toEqual({ index: 0, align: "start" });
	});

	it("does not issue a command for preserve intent or restore without memory", () => {
		expect(resolveVirtualizedScrollCommand({ intent: "preserve" })).toBeNull();
		expect(resolveVirtualizedScrollCommand({ intent: "restore" })).toBeNull();
	});
});

describe("resolveFollowOutput", () => {
	it("keeps sticking to the bottom when the operator is pinned at bottom", () => {
		// A late image load that grows an item calls followOutput; when the
		// operator is already at the bottom we want to stay stuck.
		expect(resolveFollowOutput(true)).toBe("smooth");
	});

	it("does NOT re-anchor when the operator has scrolled away", () => {
		// Regression for BORD-344: a late outbound template header image
		// finishing load must not steal the operator's scroll position.
		// Returning false tells react-virtuoso to leave the viewport alone.
		expect(resolveFollowOutput(false)).toBe(false);
	});
});
