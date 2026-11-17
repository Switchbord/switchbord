import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	INBOX_SHORTCUTS,
	type InboxShortcutKeyLike,
	resolveInboxShortcutAction,
	useInboxShortcuts,
} from "./inbox-keyboard-shortcuts";

const keyEvent = (
	overrides: Partial<{
		key: string;
		ctrlKey: boolean;
		metaKey: boolean;
		altKey: boolean;
		shiftKey: boolean;
		isTyping: boolean;
		isComposer: boolean;
	}> = {},
): InboxShortcutKeyLike => ({
	key: "j",
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	shiftKey: false,
	isTyping: false,
	isComposer: false,
	...overrides,
});

describe("resolveInboxShortcutAction", () => {
	it("keeps plain letters inert while typing so composer text is preserved", () => {
		expect(
			resolveInboxShortcutAction(keyEvent({ key: "e", isTyping: true })),
		).toBe("none");
		expect(
			resolveInboxShortcutAction(keyEvent({ key: "r", isTyping: true })),
		).toBe("none");
	});

	it("archives from the composer with a modified e shortcut", () => {
		expect(
			resolveInboxShortcutAction(
				keyEvent({
					key: "e",
					isTyping: true,
					isComposer: true,
					ctrlKey: true,
				}),
			),
		).toBe("archive");
		expect(
			resolveInboxShortcutAction(
				keyEvent({
					key: "e",
					isTyping: true,
					isComposer: true,
					metaKey: true,
				}),
			),
		).toBe("archive");
	});

	it("does not archive from non-composer typing fields", () => {
		expect(
			resolveInboxShortcutAction(
				keyEvent({ key: "e", isTyping: true, ctrlKey: true }),
			),
		).toBe("none");
	});

	it("supports tab traversal from chrome and from the focused composer", () => {
		expect(
			resolveInboxShortcutAction(keyEvent({ key: "]", altKey: true })),
		).toBe("nextTab");
		expect(
			resolveInboxShortcutAction(
				keyEvent({
					key: "]",
					isTyping: true,
					isComposer: true,
					altKey: true,
				}),
			),
		).toBe("nextTab");
		expect(
			resolveInboxShortcutAction(
				keyEvent({
					key: "[",
					isTyping: true,
					isComposer: true,
					altKey: true,
				}),
			),
		).toBe("previousTab");
	});

	it("does not traverse tabs from non-composer typing fields", () => {
		expect(
			resolveInboxShortcutAction(
				keyEvent({ key: "]", isTyping: true, altKey: true }),
			),
		).toBe("none");
	});

	it("starts Draft with me from composer-safe modifier shortcuts", () => {
		expect(
			resolveInboxShortcutAction(
				keyEvent({
					key: ".",
					isTyping: true,
					isComposer: true,
					ctrlKey: true,
				}),
			),
		).toBe("draftWithMe");
		expect(
			resolveInboxShortcutAction(
				keyEvent({
					key: ".",
					isTyping: true,
					isComposer: true,
					metaKey: true,
				}),
			),
		).toBe("draftWithMe");
	});

	it("does not start Draft with me from non-composer typing fields", () => {
		expect(
			resolveInboxShortcutAction(
				keyEvent({ key: ".", isTyping: true, ctrlKey: true }),
			),
		).toBe("none");
	});

	it("keeps legacy global shortcuts outside typing surfaces", () => {
		expect(resolveInboxShortcutAction(keyEvent({ key: "j" }))).toBe(
			"navigateDown",
		);
		expect(resolveInboxShortcutAction(keyEvent({ key: "k" }))).toBe(
			"navigateUp",
		);
		expect(resolveInboxShortcutAction(keyEvent({ key: "e" }))).toBe("archive");
		expect(
			resolveInboxShortcutAction(keyEvent({ key: "?", shiftKey: true })),
		).toBe("showHelp");
	});

	it("lists the new shortcuts in the help registry", () => {
		expect(INBOX_SHORTCUTS).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ label: "Next tab", key: "Alt+]" }),
				expect.objectContaining({ label: "Previous tab", key: "Alt+[" }),
				expect.objectContaining({
					label: "Draft with me",
					key: "Ctrl/Cmd+.",
				}),
				expect.objectContaining({
					label: "Archive from composer",
					key: "Ctrl/Cmd+E",
				}),
			]),
		);
	});
});

describe("useInboxShortcuts", () => {
	// Mirrors Radix DismissableLayer (and Radix menus): a `document` capture
	// listener handles the key and calls preventDefault() without
	// stopPropagation(), so the event still bubbles to the hook's `window`
	// listener afterwards.
	const preventInDocumentCapture = (event: KeyboardEvent) => {
		event.preventDefault();
	};

	const mountShortcuts = () => {
		const handlers = {
			onNavigateDown: vi.fn(),
			onNavigateUp: vi.fn(),
			onOpen: vi.fn(),
			onEscape: vi.fn(),
			onArchive: vi.fn(),
			onReply: vi.fn(),
			onStar: vi.fn(),
			onFocusSearch: vi.fn(),
			onShowHelp: vi.fn(),
			onNextTab: vi.fn(),
			onPreviousTab: vi.fn(),
			onDraftWithMe: vi.fn(),
		};
		renderHook(() => useInboxShortcuts(handlers));
		return handlers;
	};

	// Dispatched from <body> so it travels document (capture) → window
	// (bubble), the same path as a real key press with no focused control.
	const pressKey = (key: string): KeyboardEvent => {
		const event = new KeyboardEvent("keydown", {
			key,
			bubbles: true,
			cancelable: true,
		});
		document.body.dispatchEvent(event);
		return event;
	};

	afterEach(() => {
		document.removeEventListener("keydown", preventInDocumentCapture, {
			capture: true,
		});
		cleanup();
	});

	it("ignores an Escape an overlay already handled (defaultPrevented)", () => {
		const handlers = mountShortcuts();
		document.addEventListener("keydown", preventInDocumentCapture, {
			capture: true,
		});

		const event = pressKey("Escape");

		expect(event.defaultPrevented).toBe(true);
		expect(handlers.onEscape).not.toHaveBeenCalled();
	});

	it("handles a non-prevented Escape exactly once", () => {
		const handlers = mountShortcuts();

		const event = pressKey("Escape");

		expect(handlers.onEscape).toHaveBeenCalledTimes(1);
		expect(event.defaultPrevented).toBe(true);
	});

	it("ignores a pre-prevented j / ArrowDown but still navigates otherwise", () => {
		const handlers = mountShortcuts();
		document.addEventListener("keydown", preventInDocumentCapture, {
			capture: true,
		});

		pressKey("j");
		pressKey("ArrowDown");
		expect(handlers.onNavigateDown).not.toHaveBeenCalled();

		document.removeEventListener("keydown", preventInDocumentCapture, {
			capture: true,
		});
		pressKey("ArrowDown");
		expect(handlers.onNavigateDown).toHaveBeenCalledTimes(1);
	});
});
