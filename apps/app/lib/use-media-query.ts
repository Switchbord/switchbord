"use client";

import { useEffect, useState } from "react";

/**
 * Subscribes to a CSS media query and returns whether it matches.
 * Returns `false` during SSR to avoid hydration mismatches.
 */
const getMediaQueryList = (query: string): MediaQueryList | null => {
	if (
		typeof window === "undefined" ||
		typeof window.matchMedia !== "function"
	) {
		return null;
	}
	return window.matchMedia(query);
};

type LegacyMediaQueryList = MediaQueryList & {
	addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
	removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
};

const subscribeToMediaQuery = (
	mql: MediaQueryList,
	handler: (event: MediaQueryListEvent) => void,
) => {
	if (
		typeof mql.addEventListener === "function" &&
		typeof mql.removeEventListener === "function"
	) {
		mql.addEventListener("change", handler);
		return () => mql.removeEventListener("change", handler);
	}

	// Older Safari/iOS WebViews expose MediaQueryList.addListener instead of
	// EventTarget-style addEventListener. Without this guard, /inbox crashes
	// during the first client effect on some mobile browsers before the mobile
	// inbox tree can render.
	const legacyMql = mql as LegacyMediaQueryList;
	if (
		typeof legacyMql.addListener === "function" &&
		typeof legacyMql.removeListener === "function"
	) {
		legacyMql.addListener(handler);
		return () => legacyMql.removeListener?.(handler);
	}

	return undefined;
};

export const useMediaQuery = (query: string): boolean => {
	const [matches, setMatches] = useState(false);

	useEffect(() => {
		const mql = getMediaQueryList(query);
		if (!mql) return;

		setMatches(mql.matches);

		const handler = (event: MediaQueryListEvent) => {
			setMatches(event.matches);
		};

		return subscribeToMediaQuery(mql, handler);
	}, [query]);

	return matches;
};

/** Convenience: returns true when viewport is narrower than 768px (mobile). */
export const useIsMobile = (): boolean => useMediaQuery("(max-width: 767px)");
