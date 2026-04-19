"use client";

import { useEffect, useState } from "react";

/**
 * Subscribes to a CSS media query and returns whether it matches.
 * Returns `false` during SSR to avoid hydration mismatches.
 */
export const useMediaQuery = (query: string): boolean => {
	const [matches, setMatches] = useState(false);

	useEffect(() => {
		const mql = window.matchMedia(query);
		setMatches(mql.matches);

		const handler = (event: MediaQueryListEvent) => {
			setMatches(event.matches);
		};

		mql.addEventListener("change", handler);
		return () => mql.removeEventListener("change", handler);
	}, [query]);

	return matches;
};

/** Convenience: returns true when viewport is narrower than 768px (mobile). */
export const useIsMobile = (): boolean => useMediaQuery("(max-width: 767px)");
