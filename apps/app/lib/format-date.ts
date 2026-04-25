/**
 * Hydration-safe date formatting utilities.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `new Date(x).toLocaleString()` / `toLocaleDateString()` / `toLocaleTimeString()`
 * produce locale- and timezone-dependent output. The Next.js server renders in UTC
 * with Node's system locale; the browser renders in the user's local timezone.
 * The resulting text mismatch triggers React hydration error #418
 * ("A tree hydrated but some attributes of the server rendered HTML didn't match").
 *
 * RULES
 * -----
 * • Use `formatDate` / `formatDateTime` / `formatTime` everywhere a date ISO string
 *   is rendered inside JSX in a "use client" component.
 * • `schedule-picker.tsx` and `inbox/presence-indicator.tsx` are intentionally
 *   locale-aware (user-visible calendar/time pickers). They should use
 *   `suppressHydrationWarning` on the wrapping element instead of these helpers.
 * • `(number).toLocaleString()` on plain integers is fine — numeric formatting only
 *   differs in thousands separator and those components are pure client renders.
 */

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Returns a deterministic UTC date string: "2026-04-25".
 * Identical on server and client.
 */
export const formatDate = (iso: string | null | undefined): string => {
	if (!iso) return "—";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/**
 * Returns a deterministic UTC datetime string: "2026-04-25 14:30 UTC".
 * Identical on server and client.
 */
export const formatDateTime = (iso: string | null | undefined): string => {
	if (!iso) return "—";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
};

/**
 * Returns a deterministic UTC time string: "14:30 UTC".
 * Identical on server and client.
 */
export const formatTime = (iso: string | null | undefined): string => {
	if (!iso) return "—";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
};

/**
 * Returns a relative date label for inbox/contact surfaces where user-facing
 * language matters ("Today", "Yesterday", "Mon 21 Apr").
 *
 * This helper is intentionally locale-AWARE — it should only be used inside
 * components that add `suppressHydrationWarning` to the element, because the
 * server and client output will differ.
 */
export const formatRelativeDate = (iso: string | null | undefined): string => {
	if (!iso) return "—";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	const now = new Date();
	const diffMs = now.getTime() - d.getTime();
	const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
	if (diffDays === 0) return "Today";
	if (diffDays === 1) return "Yesterday";
	// Deterministic enough — day-of-week + date doesn't vary by timezone at day granularity
	return d.toLocaleDateString("en-US", {
		weekday: "short",
		day: "numeric",
		month: "short",
	});
};
