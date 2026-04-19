"use client";

import { useCallback, useEffect, useRef } from "react";

// ── Shortcut definitions ──────────────────────────────────────────────────

export interface ShortcutDefinition {
	/** Human-readable label shown in the help overlay */
	readonly label: string;
	/** Key or key combo (e.g. "j", "Shift+K", "?") */
	readonly key: string;
	/** Category for grouping in the help overlay */
	readonly category: "navigation" | "action" | "general";
}

export const INBOX_SHORTCUTS: readonly ShortcutDefinition[] = [
	{ label: "Next conversation", key: "j", category: "navigation" },
	{ label: "Previous conversation", key: "k", category: "navigation" },
	{ label: "Open conversation", key: "Enter", category: "navigation" },
	{ label: "Archive conversation", key: "e", category: "action" },
	{ label: "Reply / Focus compose", key: "r", category: "action" },
	{ label: "Star / Unstar", key: "s", category: "action" },
	{ label: "Keyboard shortcuts", key: "?", category: "general" },
] as const;

// ── Hook ──────────────────────────────────────────────────────────────────

export interface UseInboxShortcutsOptions {
	/** Called when the user presses `j` (next / down) */
	onNavigateDown: () => void;
	/** Called when the user presses `k` (prev / up) */
	onNavigateUp: () => void;
	/** Called when the user presses `Enter` (open selected) */
	onOpen: () => void;
	/** Called when the user presses `e` (archive) */
	onArchive: () => void;
	/** Called when the user presses `r` (reply / focus compose) */
	onReply: () => void;
	/** Called when the user presses `s` (star/unstar) */
	onStar: () => void;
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
 */
export function useInboxShortcuts({
	onNavigateDown,
	onNavigateUp,
	onOpen,
	onArchive,
	onReply,
	onStar,
	onShowHelp,
	enabled = true,
}: UseInboxShortcutsOptions): void {
	const handlersRef = useRef({
		onNavigateDown,
		onNavigateUp,
		onOpen,
		onArchive,
		onReply,
		onStar,
		onShowHelp,
	});

	// Keep the ref in sync so the effect doesn't need to re-attach on every
	// callback change.
	handlersRef.current = {
		onNavigateDown,
		onNavigateUp,
		onOpen,
		onArchive,
		onReply,
		onStar,
		onShowHelp,
	};

	const handleKeyDown = useCallback(
		(event: KeyboardEvent) => {
			if (!enabled) return;

			const target = event.target as HTMLElement | null;
			if (!target) return;

			// Ignore shortcuts when typing in inputs, textareas, or
			// contenteditable elements so we don't interfere with normal typing.
			const tagName = target.tagName;
			if (
				tagName === "INPUT" ||
				tagName === "TEXTAREA" ||
				tagName === "SELECT" ||
				target.isContentEditable
			) {
				return;
			}

			// Ignore when modifier keys are held (except for the ? which
			// requires Shift on US keyboards).
			const hasModifier =
				event.ctrlKey || event.altKey || event.metaKey;

			const key = event.key;

			switch (key) {
				case "j":
					if (hasModifier) return;
					event.preventDefault();
					handlersRef.current.onNavigateDown();
					break;
				case "k":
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
