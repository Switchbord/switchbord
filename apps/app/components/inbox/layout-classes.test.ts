import { describe, expect, it } from "vitest";
import {
	INBOX_COMPOSER_CLASS,
	INBOX_CONTACT_PANE_CLASS,
	INBOX_CONTACT_SCROLL_REGION_CLASS,
	INBOX_MESSAGE_DATE_SEPARATOR_CLASS,
	INBOX_MESSAGES_SCROLL_REGION_CLASS,
	INBOX_MOBILE_COMPOSER_CLASS,
	INBOX_MOBILE_MESSAGE_SCROLL_CLASS,
	INBOX_PANE_RESIZER_CLASS,
	INBOX_THREAD_COLUMN_CLASS,
	INBOX_VIEWPORT_SHELL_CLASS,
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

	it("exposes a visible draggable pane separator", () => {
		expectClasses(INBOX_PANE_RESIZER_CLASS, [
			"w-2",
			"cursor-col-resize",
			"bg-border/20",
			"hover:bg-border/50",
		]);
	});

	it("keeps the message thread scrollable while the composer stays anchored", () => {
		expectClasses(INBOX_THREAD_COLUMN_CLASS, ["min-h-0", "overflow-hidden"]);
		expectClasses(INBOX_MESSAGES_SCROLL_REGION_CLASS, [
			"min-h-0",
			"flex-1",
			"overflow-hidden",
		]);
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
			"min-h-0",
			"flex-1",
			"overflow-y-auto",
		]);
		expectClasses(INBOX_MOBILE_COMPOSER_CLASS, [
			"sticky",
			"bottom-0",
			"flex-none",
		]);
	});
});
