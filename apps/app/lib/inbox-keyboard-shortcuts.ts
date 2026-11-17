"use client";

import { useCallback, useEffect, useRef } from "react";

// ── Shortcut definitions ──────────────────────────────────────────────────

export interface ShortcutDefinition {
	/** Human-readable label shown in the help overlay */
	readonly label: string;
	/** Key or key combo (e.g. "j", "Shift+K", "?") */
	readonly key: string;
	/** Category for grouping in the help overlay */
	readonly category: "navigation" | "action" | "search" | "general";
}

export const INBOX_SHORTCUTS: readonly ShortcutDefinition[] = [
	// Navigation
	{ label: "Next conversation", key: "j", category: "navigation" },
	{ label: "Previous conversation", key: "k", category: "navigation" },
	{ label: "Next conversation", key: "↓", category: "navigation" },
	{ label: "Previous conversation", key: "↑", category: "navigation" },
	{ label: "Open conversation", key: "Enter", category: "navigation" },
	{ label: "Close detail / Back to list", key: "Esc", category: "navigation" },
	{ label: "Next tab", key: "Alt+]", category: "navigation" },
	{ label: "Previous tab", key: "Alt+[", category: "navigation" },
	// Actions
	{ label: "Archive conversation", key: "e", category: "action" },
	{ label: "Archive from composer", key: "Ctrl/Cmd+E", category: "action" },
	{ label: "Draft with me", key: "Ctrl/Cmd+.", category: "action" },
	{ label: "Reply / Focus compose", key: "r", category: "action" },
	{ label: "Star / Unstar", key: "s", category: "action" },
	// Search
	{ label: "Focus search", key: "/", category: "search" },
	// General
	{ label: "Keyboard shortcuts", key: "?", category: "general" },
] as const;

// ── Hook ──────────────────────────────────────────────────────────────────

/**
 * Focus inside one of these means an open overlay (menu, listbox, popover /
 * dialog, ⌘K) owns plain keys. Radix menu and select typeahead consume
 * printable keys without preventDefault(), so `defaultPrevented` alone misses them.
 */
const INBOX_OVERLAY_SELECTOR = [
	'[role="menu"]',
	'[role="menubar"]',
	'[role="listbox"]',
	'[role="dialog"]',
	'[role="alertdialog"]',
	"[data-radix-popper-content-wrapper]",
	"[cmdk-root]",
].join(",");

export interface UseInboxShortcutsOptions {
	/** Called when the user presses `j` or `↓` (next / down) */
	onNavigateDown: () => void;
	/** Called when the user presses `k` or `↑` (prev / up) */
	onNavigateUp: () => void;
	/** Called when the user presses `Enter` (open selected) */
	onOpen: () => void;
	/** Called when the user presses `Escape` (close detail / back to list) */
	onEscape: () => void;
	/** Called when the user presses `e` (archive) */
	onArchive: () => void;
	/** Called when the user presses `r` (reply / focus compose) */
	onReply: () => void;
	/** Called when the user presses `s` (star/unstar) */
	onStar: () => void;
	/** Called when the user presses `/` (focus search) */
	onFocusSearch: () => void;
	/** Called when the user presses `?` (show help) */
	onShowHelp: () => void;
	/** Called when the user presses `Alt+]` */
	onNextTab?: () => void;
	/** Called when the user presses `Alt+[` */
	onPreviousTab?: () => void;
	/** Called when the user presses `Ctrl/Cmd+.` */
	onDraftWithMe?: () => void;
	/** Whether shortcuts are currently enabled (e.g. no modal focused) */
	enabled?: boolean;
}

export type InboxShortcutAction =
	| "navigateDown"
	| "navigateUp"
	| "open"
	| "escape"
	| "archive"
	| "reply"
	| "star"
	| "focusSearch"
	| "showHelp"
	| "nextTab"
	| "previousTab"
	| "draftWithMe"
	| "none";

export interface InboxShortcutKeyLike {
	readonly key: string;
	readonly ctrlKey: boolean;
	readonly metaKey: boolean;
	readonly altKey: boolean;
	readonly shiftKey: boolean;
	readonly isTyping: boolean;
	/** True only for the main message composer textarea. */
	readonly isComposer: boolean;
}

export const resolveInboxShortcutAction = (
	event: InboxShortcutKeyLike,
): InboxShortcutAction => {
	const key = event.key;
	const commandModifier = event.ctrlKey || event.metaKey;
	const composerOrChrome = !event.isTyping || event.isComposer;

	// Always-available escape.
	if (key === "Escape") return "escape";

	// Composer-aware shortcuts: these intentionally work in the main message
	// composer, but not in other typing surfaces (search boxes, reject-reason
	// fields, etc.). Plain "e" still types an e; Ctrl/Cmd+E archives.
	// Alt+[ / Alt+] traverse tabs. Ctrl/Cmd+. triggers Draft with me.
	if (composerOrChrome && event.altKey && !event.ctrlKey && !event.metaKey) {
		if (key === "]") return "nextTab";
		if (key === "[") return "previousTab";
	}
	if (composerOrChrome && commandModifier && !event.altKey) {
		if (key.toLowerCase() === "e") return "archive";
		if (key === ".") return "draftWithMe";
	}

	if (event.isTyping) return "none";

	const hasModifier = event.ctrlKey || event.altKey || event.metaKey;
	switch (key) {
		case "j":
		case "ArrowDown":
			return hasModifier ? "none" : "navigateDown";
		case "k":
		case "ArrowUp":
			return hasModifier ? "none" : "navigateUp";
		case "Enter":
			return hasModifier ? "none" : "open";
		case "e":
			return hasModifier ? "none" : "archive";
		case "r":
			return hasModifier ? "none" : "reply";
		case "s":
			return hasModifier ? "none" : "star";
		case "/":
			return hasModifier ? "none" : "focusSearch";
		case "?":
			return event.ctrlKey || event.altKey || event.metaKey
				? "none"
				: "showHelp";
		default:
			return "none";
	}
};

/**
 * Registers global keyboard shortcuts for the inbox workspace.
 *
 * Letter shortcuts are only active when `enabled` is true (default) and the
 * active element is **not** an `<input>`, `<textarea>`, or `[contenteditable]`.
 * Exceptions are Escape, tab traversal, Draft-with-me, and Ctrl/Cmd+E archive,
 * which are intentionally composer-safe.
 *
 * Key presses whose default was already prevented (an open overlay, menu or
 * picker handled them) are ignored, so Escape dismisses only the topmost layer.
 */
export function useInboxShortcuts({
	onNavigateDown,
	onNavigateUp,
	onOpen,
	onEscape,
	onArchive,
	onReply,
	onStar,
	onFocusSearch,
	onShowHelp,
	onNextTab = () => undefined,
	onPreviousTab = () => undefined,
	onDraftWithMe = () => undefined,
	enabled = true,
}: UseInboxShortcutsOptions): void {
	const handlersRef = useRef({
		onNavigateDown,
		onNavigateUp,
		onOpen,
		onEscape,
		onArchive,
		onReply,
		onStar,
		onFocusSearch,
		onShowHelp,
		onNextTab,
		onPreviousTab,
		onDraftWithMe,
	});

	// Keep the ref in sync so the effect doesn't need to re-attach on every
	// callback change.
	handlersRef.current = {
		onNavigateDown,
		onNavigateUp,
		onOpen,
		onEscape,
		onArchive,
		onReply,
		onStar,
		onFocusSearch,
		onShowHelp,
		onNextTab,
		onPreviousTab,
		onDraftWithMe,
	};

	const handleKeyDown = useCallback(
		(event: KeyboardEvent) => {
			// A key someone already handled is not ours (BORD-1129). Radix overlays
			// (popover, dialog, ⌘K, menus) handle Escape/arrows/Enter in a
			// `document` listener and call preventDefault() without
			// stopPropagation(), so without this check one Escape closed the
			// overlay *and* the open conversation.
			if (!enabled || event.defaultPrevented) return;

			const target = event.target as HTMLElement | null;
			if (!target) return;

			const tagName = target.tagName;
			const isTyping =
				tagName === "INPUT" ||
				tagName === "TEXTAREA" ||
				tagName === "SELECT" ||
				target.isContentEditable;
			const isComposer =
				target.closest?.(
					'#inbox-message-composer, [name="inbox-message-composer"]',
				) != null;

			const action = resolveInboxShortcutAction({
				key: event.key,
				ctrlKey: event.ctrlKey,
				metaKey: event.metaKey,
				altKey: event.altKey,
				shiftKey: event.shiftKey,
				isTyping,
				isComposer,
			});

			if (action === "none") return;
			// Plain-key shortcuts (j/k/arrows/Enter/e/r/s/'/'/?) never fire from
			// inside an open overlay; Escape and modifier combos still do.
			const plainKey = !event.ctrlKey && !event.metaKey && !event.altKey;
			if (
				plainKey &&
				action !== "escape" &&
				target.closest?.(INBOX_OVERLAY_SELECTOR) != null
			)
				return;
			event.preventDefault();

			switch (action) {
				case "navigateDown":
					handlersRef.current.onNavigateDown();
					break;
				case "navigateUp":
					handlersRef.current.onNavigateUp();
					break;
				case "open":
					handlersRef.current.onOpen();
					break;
				case "escape":
					handlersRef.current.onEscape();
					break;
				case "archive":
					handlersRef.current.onArchive();
					break;
				case "reply":
					handlersRef.current.onReply();
					break;
				case "star":
					handlersRef.current.onStar();
					break;
				case "focusSearch":
					handlersRef.current.onFocusSearch();
					break;
				case "showHelp":
					handlersRef.current.onShowHelp();
					break;
				case "nextTab":
					handlersRef.current.onNextTab();
					break;
				case "previousTab":
					handlersRef.current.onPreviousTab();
					break;
				case "draftWithMe":
					handlersRef.current.onDraftWithMe();
					break;
			}
		},
		[enabled],
	);

	useEffect(() => {
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [handleKeyDown]);
}
