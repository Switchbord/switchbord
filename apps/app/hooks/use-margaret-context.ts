/**
 * BORD-326: Margaret context store.
 *
 * Replaces the old `use-page-context` hook (which only derived `pageType` /
 * `entityId` from the URL) with an explicit publish/subscribe model. Every
 * major page calls `usePublishMargaretContext(...)` with a typed
 * `PageContext`; Margaret reads the current value via `useMargaretContext()`
 * and ships it to the assistant route so both the system prompt and the
 * tool closure can ground on it.
 */
"use client";

import type { PageContext } from "@repo/ai";
import { create } from "zustand";

type MargaretContextStore = {
	context: PageContext;
	setContext: (context: PageContext) => void;
};

/**
 * Zustand store. `getState().setContext(...)` is safe to call from
 * effects; `setContext` is stable across renders thanks to zustand's
 * selector semantics.
 */
export const useMargaretContextStore = create<MargaretContextStore>((set) => ({
	context: { kind: "dashboard" },
	setContext: (context) => set({ context }),
}));

/** Read the current page context published to Margaret. */
export function useMargaretContext(): PageContext {
	return useMargaretContextStore((s) => s.context);
}
