import { describe, expect, it } from "vitest";
import {
	INBOX_COMPOSER_CLASS,
	INBOX_CONTACT_PANE_CLASS,
	INBOX_CONTACT_SCROLL_REGION_CLASS,
	INBOX_MESSAGE_DATE_SEPARATOR_CLASS,
	INBOX_MESSAGES_SCROLL_REGION_CLASS,
	INBOX_MOBILE_COMPOSER_CLASS,
	INBOX_MOBILE_MESSAGE_SCROLL_CLASS,
	INBOX_MOBILE_SCROLL_TO_BOTTOM_BUTTON_CLASS,
	INBOX_PANE_RESIZER_CLASS,
	INBOX_THREAD_COLUMN_CLASS,
	INBOX_VIEWPORT_SHELL_CLASS,
	INBOX_VIRTUALIZED_DATE_SEPARATOR_CLASS,
	INBOX_WORKSPACE_BODY_CLASS,
} from "./layout-classes";

const expectClasses = (className: string, classes: readonly string[]) => {
	for (const token of classes) {
		expect(className.split(/\s+/)).toContain(token);
	}
};

describe("inbox layout scroll containment classes", () => {
	it("lets the app shell own viewport height so only inbox panes scroll", () => {
		expectClasses(INBOX_VIEWPORT_SHELL_CLASS, [
			"flex-1",
			"min-h-0",
			"overflow-hidden",
		]);
		expect(INBOX_VIEWPORT_SHELL_CLASS).not.toContain("100dvh");
		expectClasses(INBOX_WORKSPACE_BODY_CLASS, [
			"min-h-0",
			"flex-1",
			"overflow-hidden",
		]);
	});

	it("exposes a zero-width draggable pane separator overlaying the divider", () => {
		// The resizer consumes no layout width — the drag hit area is an
		// absolutely-positioned child span inside the JSX, and the visible
		// affordance is a floating textured grip handle. No background token
		// may reintroduce a visible bar.
		expectClasses(INBOX_PANE_RESIZER_CLASS, [
			"w-0",
			"cursor-col-resize",
			"overflow-visible",
		]);
		expect(INBOX_PANE_RESIZER_CLASS).not.toMatch(/(^|\s)bg-/);
	});

	it("keeps the message thread scrollable while the composer stays anchored", () => {
		expectClasses(INBOX_THREAD_COLUMN_CLASS, ["min-h-0", "overflow-hidden"]);
		expectClasses(INBOX_MESSAGES_SCROLL_REGION_CLASS, [
			"min-h-0",
			"flex-1",
			"overflow-hidden",
			"inbox-overlay-scrollbar",
		]);
		// The bottom inset shadow (a leftover from the edge-to-edge composer)
		// painted a dark smudge band above the floating composer bubble — only
		// the top inset shadow survives.
		expect(INBOX_MESSAGES_SCROLL_REGION_CLASS).not.toContain(
			"inset_0_-18px_32px_-30px",
		);
		expect(INBOX_MESSAGES_SCROLL_REGION_CLASS).toContain(
			"inset_0_18px_30px_-32px",
		);
		// Floating-bubble layout: the layout class owns sticky anchoring plus
		// the surrounding chat background/padding, so the composer appears to
		// float over the same surface as the message bubbles (not a grey strip).
		expectClasses(INBOX_COMPOSER_CLASS, [
			"inbox-chat-bg",
			"sticky",
			"bottom-0",
			"flex-none",
			"px-4",
			"pb-4",
		]);
		expect(INBOX_COMPOSER_CLASS).not.toContain("border-t");
		expect(INBOX_COMPOSER_CLASS).not.toContain("bg-card");
		expect(INBOX_COMPOSER_CLASS).not.toContain("mx-4");
		expect(INBOX_COMPOSER_CLASS).not.toContain("mb-4");
		expect(INBOX_COMPOSER_CLASS).not.toContain("p-4");
	});

	it("keeps date separators centered and sticky within the message scroll area", () => {
		expectClasses(INBOX_MESSAGE_DATE_SEPARATOR_CLASS, [
			"sticky",
			"top-3",
			"z-20",
			"justify-center",
		]);
		expect(INBOX_MESSAGE_DATE_SEPARATOR_CLASS).toContain("w-fit");
		expect(INBOX_MESSAGE_DATE_SEPARATOR_CLASS).toContain("rounded-full");
		expect(INBOX_MESSAGE_DATE_SEPARATOR_CLASS).toContain("border-border/70");
	});

	it("drops the dead sticky positioning for separators inside virtualized rows", () => {
		const tokens = INBOX_VIRTUALIZED_DATE_SEPARATOR_CLASS.split(/\s+/);
		expect(tokens).not.toContain("sticky");
		expect(tokens).not.toContain("top-3");
		expectClasses(INBOX_VIRTUALIZED_DATE_SEPARATOR_CLASS, [
			"mx-auto",
			"my-3",
			"w-fit",
			"rounded-full",
		]);
	});

	it("keeps the contact pane independent from message scrolling", () => {
		expectClasses(INBOX_CONTACT_PANE_CLASS, ["min-h-0", "overflow-hidden"]);
		expectClasses(INBOX_CONTACT_SCROLL_REGION_CLASS, [
			"min-h-0",
			"flex-1",
			"overflow-hidden",
		]);
	});

	it("uses the same fixed-composer pattern on mobile", () => {
		expectClasses(INBOX_MOBILE_MESSAGE_SCROLL_CLASS, [
			"relative",
			"min-h-0",
			"flex-1",
			"overflow-hidden",
			"inbox-overlay-scrollbar",
		]);
		expect(INBOX_MOBILE_MESSAGE_SCROLL_CLASS).not.toContain(
			"inset_0_-16px_30px_-28px",
		);
		expect(INBOX_MOBILE_MESSAGE_SCROLL_CLASS).toContain(
			"inset_0_16px_28px_-30px",
		);
		expectClasses(INBOX_MOBILE_COMPOSER_CLASS, [
			"sticky",
			"bottom-0",
			"flex-none",
		]);
		// The scroll-to-bottom button floats inside the message region (above
		// the composer) and respects the right safe-area inset.
		expectClasses(INBOX_MOBILE_SCROLL_TO_BOTTOM_BUTTON_CLASS, [
			"bottom-3",
			"right-[max(0.75rem,env(safe-area-inset-right))]",
		]);
	});
});
