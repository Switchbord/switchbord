// BORD-347: derive online / last-seen from `contacts.last_seen_at`.
//
// No polling. No per-contact realtime. The last_seen_at is bumped on every
// inbound message in the webhook pipeline (see upsertInboundContact) and the
// inbox also patches it from inbound message realtime records while the
// conversation is open. Online is derived from (now() - last_seen_at) < 2 minutes.

"use client";

import { cn } from "@repo/design-system/lib/utils";
import { useEffect, useState } from "react";

export const ONLINE_WINDOW_MS = 2 * 60 * 1000;

export const isContactOnline = (
	lastSeenAt: string | null | undefined,
	now: Date = new Date(),
): boolean => {
	if (!lastSeenAt) return false;
	const ts = Date.parse(lastSeenAt);
	if (Number.isNaN(ts)) return false;
	return now.getTime() - ts < ONLINE_WINDOW_MS;
};

/**
 * Render a relative-time string for a `last_seen_at` timestamp, mirroring
 * the WhatsApp Web style:
 *   < 1min      → "just now"
 *   < 60min     → "Nm ago"
 *   same day    → "Nh ago"
 *   yesterday   → "yesterday"
 *   < 7 days    → "N days ago"
 *   same year   → "Apr 15"
 *   otherwise   → "Apr 15 2025"
 */
export const formatLastSeen = (
	lastSeenAt: string | null | undefined,
	now: Date = new Date(),
): string | null => {
	if (!lastSeenAt) return null;
	const ts = Date.parse(lastSeenAt);
	if (Number.isNaN(ts)) return null;

	const diffMs = now.getTime() - ts;
	const diffMin = Math.floor(diffMs / 60_000);

	if (diffMin < 1) return "just now";
	if (diffMin < 60) return `${diffMin}m ago`;

	const then = new Date(ts);
	const sameDay =
		then.getFullYear() === now.getFullYear() &&
		then.getMonth() === now.getMonth() &&
		then.getDate() === now.getDate();
	if (sameDay) {
		const diffH = Math.floor(diffMin / 60);
		return `${diffH}h ago`;
	}

	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	const isYesterday =
		then.getFullYear() === yesterday.getFullYear() &&
		then.getMonth() === yesterday.getMonth() &&
		then.getDate() === yesterday.getDate();
	if (isYesterday) return "yesterday";

	const diffDays = Math.floor(diffMs / 86_400_000);
	if (diffDays < 7) return `${diffDays} days ago`;

	const sameYear = then.getFullYear() === now.getFullYear();
	const monthDay = then.toLocaleString("en-US", {
		month: "short",
		day: "numeric",
	});
	return sameYear ? monthDay : `${monthDay} ${then.getFullYear()}`;
};

export const buildCustomerPresenceLabel = ({
	lastSeenAt,
	now = new Date(),
}: {
	readonly lastSeenAt: string | null | undefined;
	readonly now?: Date;
}): string | null => {
	if (isContactOnline(lastSeenAt, now)) return "Customer online";
	const seen = formatLastSeen(lastSeenAt, now);
	return seen ? `Customer last seen ${seen}` : null;
};

interface PresenceIndicatorProps {
	readonly lastSeenAt: string | null | undefined;
	readonly className?: string;
	readonly showDot?: boolean;
	readonly variant?: "inline" | "text-only" | "dot-only";
}

export const PresenceIndicator = ({
	lastSeenAt,
	className,
	showDot = true,
	variant = "inline",
}: PresenceIndicatorProps) => {
	// BORD-350: defer to post-mount to avoid SSR/client hydration mismatch
	// (React #418). The server renders with a stale "now" and may disagree
	// with the client's "now" on whether the contact is online — resulting
	// in different text. Render nothing on server + first client paint.
	const [mounted, setMounted] = useState(false);
	useEffect(() => {
		setMounted(true);
	}, []);
	if (!mounted) return null;

	const now = new Date();
	const online = isContactOnline(lastSeenAt, now);
	const label = buildCustomerPresenceLabel({ lastSeenAt, now });

	if (variant === "dot-only") {
		if (!online) return null;
		return (
			<span
				role="img"
				aria-label="online"
				title="online"
				className={cn(
					"inline-block size-2 rounded-full bg-emerald-500",
					className,
				)}
			/>
		);
	}

	if (!label) return null;

	if (online) {
		return (
			<span
				className={cn(
					"inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400",
					className,
				)}
			>
				{showDot && variant !== "text-only" ? (
					<span className="size-1.5 rounded-full bg-emerald-500" />
				) : null}
				<span>{label}</span>
			</span>
		);
	}

	return (
		<span
			className={cn(
				"inline-flex items-center gap-1.5 text-xs text-muted-foreground",
				className,
			)}
		>
			<span>{label}</span>
		</span>
	);
};
