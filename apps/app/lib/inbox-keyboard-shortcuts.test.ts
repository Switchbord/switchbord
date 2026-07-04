import { describe, expect, it } from "vitest";
import {
	INBOX_SHORTCUTS,
	type InboxShortcutKeyLike,
	resolveInboxShortcutAction,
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
