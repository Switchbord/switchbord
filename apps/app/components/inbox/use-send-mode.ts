// ---------------------------------------------------------------------------
// BORD-348: send-mode hook
// ---------------------------------------------------------------------------
// Persists the operator's composer Enter/Ctrl+Enter preference in
// localStorage. Default is "enter" (Enter sends; Ctrl+Enter and Shift+Enter
// insert newlines — Shift+Enter always, Ctrl+Enter only when not in
// "ctrl-enter" mode). The preference is per-browser, not per-workspace.

"use client";

import { useCallback, useEffect, useState } from "react";

export type SendMode = "enter" | "ctrl-enter";
export const SEND_MODE_STORAGE_KEY = "switchbord.composer.sendMode";

const isSendMode = (value: unknown): value is SendMode =>
	value === "enter" || value === "ctrl-enter";

/**
 * Read the current send mode from localStorage (SSR-safe).
 * Exported so tests can call it directly.
 */
export const readSendMode = (
	storage: Storage | null = typeof window === "undefined"
		? null
		: window.localStorage,
): SendMode => {
	if (!storage) return "enter";
	try {
		const raw = storage.getItem(SEND_MODE_STORAGE_KEY);
		if (isSendMode(raw)) return raw;
	} catch {
		// ignore storage errors (private mode, quota, etc.)
	}
	return "enter";
};

/**
 * Persist a new send mode to localStorage.
 */
export const writeSendMode = (
	mode: SendMode,
	storage: Storage | null = typeof window === "undefined"
		? null
		: window.localStorage,
): void => {
	if (!storage) return;
	try {
		storage.setItem(SEND_MODE_STORAGE_KEY, mode);
	} catch {
		// ignore
	}
};

/**
 * Keyboard resolver: given a keydown event + current mode, returns the
 * action to take: "send", "newline" (insert newline), or "default"
 * (pass-through).
 *
 * Rules:
 *   - Shift+Enter is ALWAYS a newline (regardless of mode).
 *   - In "enter" mode: Enter alone sends; Ctrl/Meta+Enter is a no-op
 *     (we return "default" and let the browser pass-through — the user
 *     was holding a modifier that has no composer meaning here).
 *   - In "ctrl-enter" mode: Ctrl/Meta+Enter sends; Enter alone inserts
 *     a newline (we return "newline" so the caller suppresses the
 *     default and handles textarea insertion).
 */
export interface KeyLike {
	readonly key: string;
	readonly shiftKey: boolean;
	readonly ctrlKey: boolean;
	readonly metaKey: boolean;
}

export type ComposerKeyAction = "send" | "newline" | "default";

export const resolveComposerKeyAction = (
	event: KeyLike,
	mode: SendMode,
): ComposerKeyAction => {
	if (event.key !== "Enter") return "default";
	if (event.shiftKey) return "newline";
	const modifier = event.ctrlKey || event.metaKey;
	if (mode === "enter") {
		if (modifier) return "default";
		return "send";
	}
	// ctrl-enter mode
	if (modifier) return "send";
	return "newline";
};

/**
 * React hook returning the current mode and a `toggle()` that flips it
 * and persists the choice. The double-click debounce (single-click does
 * nothing) is handled by the caller.
 */
export const useSendMode = (): {
	mode: SendMode;
	setMode: (m: SendMode) => void;
	toggle: () => void;
} => {
	const [mode, setModeState] = useState<SendMode>("enter");

	useEffect(() => {
		setModeState(readSendMode());
	}, []);

	const setMode = useCallback((m: SendMode) => {
		setModeState(m);
		writeSendMode(m);
	}, []);

	const toggle = useCallback(() => {
		setModeState((current) => {
			const next: SendMode = current === "enter" ? "ctrl-enter" : "enter";
			writeSendMode(next);
			return next;
		});
	}, []);

	return { mode, setMode, toggle };
};
