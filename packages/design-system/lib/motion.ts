/**
 * Motion tokens — JS-land mirrors of the CSS custom properties defined in
 * packages/design-system/styles/globals.css. Prefer the CSS variables in
 * stylesheets; use these constants for inline styles, framer-motion configs,
 * or JS-driven animations that need numeric values.
 */

export const motionDurations = {
	fast: 120,
	base: 180,
	slow: 240,
} as const;

export const motionEasings = {
	standard: "cubic-bezier(0.2, 0, 0.38, 0.9)",
	entrance: "cubic-bezier(0, 0, 0.38, 0.9)",
	exit: "cubic-bezier(0.2, 0, 1, 0.9)",
} as const;

export type MotionDuration = keyof typeof motionDurations;
export type MotionEasing = keyof typeof motionEasings;
