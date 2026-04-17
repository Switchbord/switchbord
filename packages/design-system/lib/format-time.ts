/**
 * Format a date as a compact relative-time string suitable for dense
 * operator UIs (inbox rows, activity logs). Designed to render inside a
 * fixed-width tabular-nums cell ≤ 3 characters wide wherever possible.
 *
 *   <1h  → "1m" … "59m"
 *   <1d  → "1h" … "23h"
 *   <1w  → "1d" … "6d"
 *   ≥1w  → locale short date ("Apr 17")
 */
export function formatRelativeTime(input: Date | string | number): string {
	const date =
		typeof input === "string" || typeof input === "number"
			? new Date(input)
			: input;
	if (Number.isNaN(date.getTime())) return "";
	const now = Date.now();
	const diff = Math.max(0, now - date.getTime());
	const minute = 60_000;
	const hour = 3_600_000;
	const day = 86_400_000;
	if (diff < hour) return `${Math.max(1, Math.floor(diff / minute))}m`;
	if (diff < day) return `${Math.floor(diff / hour)}h`;
	if (diff < 7 * day) return `${Math.floor(diff / day)}d`;
	return date.toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}

/**
 * Compact contact initials for Avatar fallbacks.
 * "Ada Lovelace" → "AL", "Ada" → "A", "" → "?".
 */
export function initials(name: string | null | undefined): string {
	if (!name) return "?";
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return "?";
	if (parts.length === 1) return parts[0]!.charAt(0).toUpperCase();
	return (
		parts[0]!.charAt(0) + parts[parts.length - 1]!.charAt(0)
	).toUpperCase();
}
