"use client";

import { useCallback, useState } from "react";

/**
 * Persist a piece of state to `window.localStorage` under `key`.
 *
 * On the server (or when storage is unavailable) the hook silently falls back
 * to in-memory state initialised from `initial`. Reads and writes are wrapped
 * in try/catch so a throwing storage quota or JSON parse never crashes the
 * component tree.
 */
export function useLocalStorage<T>(
	key: string,
	initial: T,
): [T, (value: T) => void] {
	const [state, setState] = useState<T>(() => {
		if (typeof window === "undefined") return initial;
		try {
			const raw = window.localStorage.getItem(key);
			return raw ? (JSON.parse(raw) as T) : initial;
		} catch {
			return initial;
		}
	});

	const set = useCallback(
		(value: T) => {
			setState(value);
			try {
				window.localStorage.setItem(key, JSON.stringify(value));
			} catch {
				// ignore quota / private-mode / SSR errors
			}
		},
		[key],
	);

	return [state, set];
}
