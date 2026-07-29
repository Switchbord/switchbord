import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import InboxLoading from "./loading";

// FCP regression guard.
//
// The /inbox route-level skeleton must contain at least one CONTENTFUL node.
// Per the paint-timing spec, a background COLOR is not contentful — only text,
// images, non-white canvas and SVG are. A skeleton built purely from
// <div>/<Skeleton> boxes paints a visible frame that first-contentful-paint
// never counts, so FCP stalls until the real content arrives after the
// document finishes streaming (~3.2s p50 on prod, per nav_response_end RUM).
//
// Confirmed on the rendered component output in headless Chromium (5 runs each):
//   old markup (colour boxes only) ......... no FCP entry at all (5/5)
//   current markup ......................... FCP 24-36 ms (5/5)
//
// If this test fails, someone replaced the inline icons with plain colour
// boxes and silently removed FCP from the inbox route again.

describe("InboxLoading (route skeleton)", () => {
	afterEach(() => {
		cleanup();
	});

	test("renders at least one contentful SVG node so FCP can fire", () => {
		const { container } = render(<InboxLoading />);

		const svgs = container.querySelectorAll("svg");

		expect(svgs.length).toBeGreaterThan(0);
	});

	test("keeps the sidebar-trigger and rail glyphs at size-4 to avoid layout shift", () => {
		const { container } = render(<InboxLoading />);

		const svgs = Array.from(container.querySelectorAll("svg"));

		// 1 sidebar trigger + 4 rail sections, all matching the real chrome.
		expect(svgs).toHaveLength(5);
		for (const svg of svgs) {
			expect(svg.getAttribute("class")).toContain("size-4");
		}
	});

	test("still mirrors the real inbox frame dimensions", () => {
		const { container } = render(<InboxLoading />);

		// w-[340px] conversations column and the h-14 header are what keep the
		// skeleton→content swap free of layout shift.
		expect(container.querySelector(".w-\\[340px\\]")).not.toBeNull();
		expect(container.querySelector("header.h-14")).not.toBeNull();
	});
});
