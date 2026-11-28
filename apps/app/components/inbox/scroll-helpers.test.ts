import type { Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import type { MessageRenderItem } from "./media-grouping";
import {
	countMessagesAfter,
	getLatestThreadMessage,
	getThreadItemKey,
	getThreadViewportAnchor,
	hasNewLocalOutboundMessage,
	isThreadPreview,
	isWithinBottomThreshold,
	NEAR_BOTTOM_THRESHOLD_PX,
	resolveFirstItemIndexShift,
	resolveFollowOutput,
	resolvePrependedItemCount,
	resolveThreadInitialLocation,
	shouldRenderVirtualizedThread,
	THREAD_ITEM_KEY_ATTRIBUTE,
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

// ---------------------------------------------------------------------------
// Thread scroll memory helpers
// ---------------------------------------------------------------------------

const message = (
	id: string,
	createdAt: string,
	direction: Message["direction"] = "inbound",
): Message => ({
	id,
	direction,
	deliveryStatus: "delivered",
	authorLabel: direction === "inbound" ? "Customer" : "Operator",
	body: `Body ${id}`,
	createdAt,
});

const row = (
	id: string,
	minute: number,
	direction: Message["direction"] = "inbound",
): MessageRenderItem => ({
	kind: "message",
	message: message(
		id,
		`2026-11-20T10:${String(minute).padStart(2, "0")}:00.000Z`,
		direction,
	),
	isRunStart: true,
	isRunEnd: true,
});

const separator = (key: string): MessageRenderItem => ({
	kind: "date-separator",
	key,
	label: key,
});

describe("getThreadItemKey", () => {
	it("keys every render item kind the way the thread rows are keyed", () => {
		expect(getThreadItemKey(row("m1", 1))).toBe("m1");
		expect(getThreadItemKey(separator("2026-11-20"))).toBe("date-2026-11-20");
		expect(
			getThreadItemKey({
				kind: "group",
				group: {
					kind: "image-group",
					direction: "inbound",
					messages: [
						message("img-1", "2026-11-20T10:00:00.000Z"),
						message("img-2", "2026-11-20T10:00:10.000Z"),
					],
				},
			}),
		).toBe("group-img-1");
		expect(
			getThreadItemKey({
				kind: "ctwa-inline-attribution",
				messageId: "m9",
				referral: {} as never,
				createdAt: "2026-11-20T10:00:00.000Z",
			}),
		).toBe("ctwa-inline-m9");
	});
});

describe("resolveThreadInitialLocation", () => {
	const items = [separator("d1"), row("m1", 1), row("m2", 2), row("m3", 3)];

	it("opens a conversation without memory on its latest message", () => {
		expect(resolveThreadInitialLocation({ items, remembered: null })).toEqual({
			location: { index: "LAST", align: "end" },
			startsAwayFromBottom: false,
			restored: null,
		});
	});

	it("restores the remembered row and its pixel offset", () => {
		const remembered = {
			anchorKey: "m2",
			anchorOffset: -24,
			lastSeen: { id: "m3", createdAt: "2026-11-20T10:03:00.000Z" },
		};
		expect(resolveThreadInitialLocation({ items, remembered })).toEqual({
			location: { index: 2, align: "start", offset: 24 },
			startsAwayFromBottom: true,
			restored: remembered,
		});
	});

	it("falls back to the latest message, never the first, when the remembered row is gone", () => {
		const result = resolveThreadInitialLocation({
			items,
			remembered: { anchorKey: "deleted", anchorOffset: 0, lastSeen: null },
		});
		expect(result.location).toEqual({ index: "LAST", align: "end" });
		expect(result.startsAwayFromBottom).toBe(false);
	});

	it("centers a message-search hit instead of the remembered row", () => {
		expect(
			resolveThreadInitialLocation({
				items,
				remembered: { anchorKey: "m2", anchorOffset: 0, lastSeen: null },
				searchAnchorIndex: 1,
			}).location,
		).toEqual({ index: 1, align: "center" });
	});
});

describe("resolvePrependedItemCount", () => {
	it("counts rows inserted above the first shared message row", () => {
		const previous = [separator("d2"), row("m5", 5), row("m6", 6)];
		const next = [
			separator("d1"),
			row("m1", 1),
			row("m2", 2),
			separator("d2"),
			row("m3", 3),
			row("m4", 4),
			row("m5", 5),
			row("m6", 6),
		];
		expect(resolvePrependedItemCount(previous, next)).toBe(5);
	});

	it("ignores rows appended at the bottom", () => {
		const previous = [separator("d1"), row("m1", 1)];
		expect(
			resolvePrependedItemCount(previous, [...previous, row("m2", 2)]),
		).toBe(0);
	});

	it("reports rows removed above as a negative shift", () => {
		const previous = [separator("d1"), row("m1", 1), row("m2", 2)];
		const next = [separator("d1"), row("m2", 2)];
		expect(resolvePrependedItemCount(previous, next)).toBe(-1);
	});

	it("does not shift for an unrelated or empty list", () => {
		expect(resolvePrependedItemCount([row("a", 1)], [row("b", 2)])).toBe(0);
		expect(resolvePrependedItemCount([], [row("b", 2)])).toBe(0);
	});
});

describe("countMessagesAfter", () => {
	const items = [
		separator("d1"),
		row("m1", 1),
		row("m2", 2),
		row("m3", 3),
		row("m4", 4),
	];

	it("counts messages newer than the watermark", () => {
		expect(
			countMessagesAfter(items, {
				id: "m2",
				createdAt: "2026-11-20T10:02:00.000Z",
			}),
		).toBe(2);
	});

	it("is zero without a watermark or when nothing arrived", () => {
		expect(countMessagesAfter(items, null)).toBe(0);
		expect(
			countMessagesAfter(items, {
				id: "m4",
				createdAt: "2026-11-20T10:04:00.000Z",
			}),
		).toBe(0);
	});

	it("falls back to timestamps when the watermark row was replaced", () => {
		expect(
			countMessagesAfter(items, {
				id: "local-123",
				createdAt: "2026-11-20T10:03:00.000Z",
			}),
		).toBe(1);
	});

	it("counts each image of a grouped run", () => {
		const grouped: MessageRenderItem[] = [
			row("m1", 1),
			{
				kind: "group",
				group: {
					kind: "image-group",
					direction: "inbound",
					messages: [
						message("img-1", "2026-11-20T10:05:00.000Z"),
						message("img-2", "2026-11-20T10:05:10.000Z"),
					],
				},
			},
		];
		expect(
			countMessagesAfter(grouped, {
				id: "m1",
				createdAt: "2026-11-20T10:01:00.000Z",
			}),
		).toBe(2);
	});
});

describe("isThreadPreview / resolveFirstItemIndexShift", () => {
	it("treats a list with at most one message row as the preview", () => {
		expect(isThreadPreview([])).toBe(true);
		expect(isThreadPreview([separator("d1"), row("m9", 9)])).toBe(true);
		expect(isThreadPreview([separator("d1"), row("m8", 8), row("m9", 9)])).toBe(
			false,
		);
	});

	it("does not shift when the one-row preview grows into the full window", () => {
		const full = [
			separator("d1"),
			...Array.from({ length: 30 }, (_, index) => row(`m${index}`, index)),
		];
		const preview = [full[0], full[full.length - 1]];
		expect(resolvePrependedItemCount(preview, full)).toBe(29);
		expect(resolveFirstItemIndexShift(preview, full)).toBe(0);
		// Real history above a full list still shifts.
		expect(resolveFirstItemIndexShift([full[0], ...full.slice(10)], full)).toBe(
			9,
		);
	});
});

describe("getLatestThreadMessage / hasNewLocalOutboundMessage", () => {
	it("counts only incoming messages, so a replaced own message is not new", () => {
		// The watermark was the optimistic row; its server copy replaced it.
		const items = [row("m1", 1), row("server-copy", 2, "outbound")];
		expect(
			countMessagesAfter(items, {
				id: "local-1700000000000-abc123",
				createdAt: "2026-11-20T10:01:30.000Z",
			}),
		).toBe(0);
		expect(
			countMessagesAfter([...items, row("m3", 3)], {
				id: "local-1700000000000-abc123",
				createdAt: "2026-11-20T10:01:30.000Z",
			}),
		).toBe(1);
	});

	it("detects an own photo that joined an image group", () => {
		const previous = [row("m1", 1)];
		const grouped: MessageRenderItem = {
			kind: "group",
			group: {
				kind: "image-group",
				direction: "outbound",
				messages: [
					message("img-1", "2026-11-20T10:02:00.000Z", "outbound"),
					message(
						"local-1700000000000-abc123",
						"2026-11-20T10:02:10.000Z",
						"outbound",
					),
				],
			},
		};
		expect(hasNewLocalOutboundMessage(previous, [...previous, grouped])).toBe(
			true,
		);
	});

	it("returns the newest message row as the seen watermark", () => {
		expect(
			getLatestThreadMessage([separator("d1"), row("m1", 1), row("m2", 2)]),
		).toEqual({ id: "m2", createdAt: "2026-11-20T10:02:00.000Z" });
		expect(getLatestThreadMessage([separator("d1")])).toBeNull();
	});

	it("detects an optimistic send from this browser only", () => {
		const previous = [row("m1", 1)];
		expect(
			hasNewLocalOutboundMessage(previous, [
				...previous,
				row("local-1700000000000-abc123", 2, "outbound"),
			]),
		).toBe(true);
		// A teammate's or the automation's reply does not pull the view down.
		expect(
			hasNewLocalOutboundMessage(previous, [
				...previous,
				row("m2", 2, "outbound"),
			]),
		).toBe(false);
		expect(
			hasNewLocalOutboundMessage(previous, [...previous, row("m2", 2)]),
		).toBe(false);
	});
});

describe("getThreadViewportAnchor", () => {
	it("returns the first row intersecting the viewport with its offset", () => {
		const scroller = document.createElement("div");
		const rects: Record<string, readonly [number, number]> = {
			m1: [-300, -200],
			m2: [-40, 60],
			m3: [60, 160],
		};
		for (const [key, [top, bottom]] of Object.entries(rects)) {
			const element = document.createElement("div");
			element.setAttribute(THREAD_ITEM_KEY_ATTRIBUTE, key);
			element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
			scroller.append(element);
		}
		scroller.getBoundingClientRect = () => ({ top: 0, bottom: 500 }) as DOMRect;
		expect(getThreadViewportAnchor(scroller)).toEqual({
			key: "m2",
			offset: -40,
		});
	});

	it("returns null for a collapsed (hidden) viewport", () => {
		const scroller = document.createElement("div");
		scroller.getBoundingClientRect = () => ({ top: 0, bottom: 0 }) as DOMRect;
		expect(getThreadViewportAnchor(scroller)).toBeNull();
	});
});
