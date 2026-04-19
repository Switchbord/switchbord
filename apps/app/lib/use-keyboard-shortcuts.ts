"use client";

import { useCallback, useEffect, useRef } from "react";

// ── Types ────────────────────────────────────────────────────────────────────

export interface UseKeyboardShortcutOptions {
	/** Require a modifier key alongside the main key */
	modifier?: "ctrl" | "alt" | "meta";
	/** Whether to call event.preventDefault() when the shortcut fires (default: true) */
	preventDefault?: boolean;
	/** Whether the shortcut is currently active (default: true) */
	enabled?: boolean;
	/**
	 * Whether to ignore the shortcut when an input/textarea/select or
	 * contenteditable element is focused (default: true).
	 * Set to false for shortcuts that should fire even while typing
	 * (e.g. Escape).
	 */
	ignoreWhenTyping?: boolean;
}

// ── Hook ─────────────────────────────────────────────────────────────────────

/**
 * Registers a single keyboard shortcut.
 *
 * - Handles modifier key combinations (ctrl, alt, meta).
 * - Cleans up the event listener on unmount.
 * - By default, ignores shortcuts when the user is typing in an
 *   `<input>`, `<textarea>`, `<select>`, or `[contenteditable]` element.
 *   Set `ignoreWhenTyping: false` to override (useful for Escape).
 */
export function useKeyboardShortcut(
	key: string,
	handler: () => void,
	options: UseKeyboardShortcutOptions = {},
): void {
	const {
		modifier,
		preventDefault = true,
		enabled = true,
		ignoreWhenTyping = true,
	} = options;

	const handlerRef = useRef(handler);
	handlerRef.current = handler;

	const handleKeyDown = useCallback(
		(event: KeyboardEvent) => {
			if (!enabled) return;

			const target = event.target as HTMLElement | null;
			if (!target) return;

			// Optionally ignore when typing in form elements.
			if (ignoreWhenTyping) {
				const tagName = target.tagName;
				if (
					tagName === "INPUT" ||
					tagName === "TEXTAREA" ||
					tagName === "SELECT" ||
					target.isContentEditable
				) {
					return;
				}
			}

			// Check modifier key requirement.
			if (modifier === "ctrl" && !event.ctrlKey) return;
			if (modifier === "alt" && !event.altKey) return;
			if (modifier === "meta" && !event.metaKey) return;

			// If a modifier is required, ensure no OTHER modifiers are held.
			if (modifier === "ctrl" && (event.altKey || event.metaKey)) return;
			if (modifier === "alt" && (event.ctrlKey || event.metaKey)) return;
			if (modifier === "meta" && (event.ctrlKey || event.altKey)) return;

			// If no modifier is required, block when any modifier IS held
			// (unless the key itself needs Shift, e.g. "?" on US keyboards).
			if (!modifier) {
				const needsShift =
					key.length === 1 && key !== key.toLowerCase();
				if (event.ctrlKey || event.altKey || event.metaKey) return;
				if (!needsShift && event.shiftKey) return;
			}

			if (event.key !== key) return;

			if (preventDefault) {
				event.preventDefault();
			}

			handlerRef.current();
		},
		[key, modifier, preventDefault, enabled, ignoreWhenTyping],
	);

	useEffect(() => {
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [handleKeyDown]);
}
