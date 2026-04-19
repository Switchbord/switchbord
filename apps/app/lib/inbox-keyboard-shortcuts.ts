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
	// Actions
	{ label: "Archive conversation", key: "e", category: "action" },
	{ label: "Reply / Focus compose", key: "r", category: "action" },
	{ label: "Star / Unstar", key: "s", category: "action" },
	// Search
	{ label: "Focus search", key: "/", category: "search" },
	// General
	{ label: "Keyboard shortcuts", key: "?", category: "general" },
] as const;

// ── Hook ──────────────────────────────────────────────────────────────────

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
	/** Whether shortcuts are currently enabled (e.g. no input focused) */
	enabled?: boolean;
}

/**
 * Registers global keyboard shortcuts for the inbox workspace.
 *
 * Shortcuts are only active when `enabled` is true (default) and the
 * active element is **not** an `<input>`, `<textarea>`, or `[contenteditable]`.
 * The only exception is `Escape` which fires regardless so the user can
 * always exit a focused input.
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
	};

	const handleKeyDown = useCallback(
		(event: KeyboardEvent) => {
			if (!enabled) return;

			const target = event.target as HTMLElement | null;
			if (!target) return;

			// Ignore shortcuts when typing in inputs, textareas, or
			// contenteditable elements so we don't interfere with normal typing.
			// Exception: Escape fires even when typing so the user can always
			// exit a focused input.
			const tagName = target.tagName;
			const isTyping =
				tagName === "INPUT" ||
				tagName === "TEXTAREA" ||
				tagName === "SELECT" ||
				target.isContentEditable;

			const key = event.key;

			// Escape always fires — it's the universal "get me out" key.
			if (key === "Escape") {
				event.preventDefault();
				handlersRef.current.onEscape();
				return;
			}

			if (isTyping) return;

			// Ignore when modifier keys are held (except for ? which
			// requires Shift on US keyboards).
			const hasModifier =
				event.ctrlKey || event.altKey || event.metaKey;

			switch (key) {
				case "j":
				case "ArrowDown":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onNavigateDown();
					break;
				case "k":
				case "ArrowUp":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onNavigateUp();
					break;
				case "Enter":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onOpen();
					break;
				case "e":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onArchive();
					break;
				case "r":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onReply();
					break;
				case "s":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onStar();
					break;
				case "/":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onFocusSearch();
					break;
				case "?":
					// ? is Shift+/ on US keyboards. Allow Shift modifier.
					if (event.ctrlKey || event.altKey || event.metaKey) return;
					event.preventDefault();
					handlersRef.current.onShowHelp();
					break;
				default:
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
