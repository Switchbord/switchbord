"use client";

// BORD-351: SSR-safe relative time component.
//
// `formatRelativeTime()` computes "5m", "3h", "2d" etc from the current clock.
// The server's "now" at SSR time inevitably differs from the client's "now"
// at hydration time, producing different text and triggering React error
// #418 (hydration text mismatch) on dense list pages.
//
// Strategy: render nothing on server + first client paint, then fill in the
// relative string after mount. The semantic <time dateTime={iso}> still
// emits the absolute timestamp to assistive tech + HTML tooling; only the
// human-facing relative text is deferred.

import { useEffect, useState } from "react";
import { cn } from "../../lib/utils";
import { formatRelativeTime } from "../../lib/format-time";

export interface RelativeTimeProps {
	/** ISO string, Date, or ms timestamp */
	readonly value: string | number | Date | null | undefined;
	readonly className?: string;
	readonly title?: string;
	/** Refresh cadence in ms (default 60_000 — one minute). Set to 0 to disable. */
	readonly refreshMs?: number;
	/** Text to show before hydration / when value is missing. Default: "". */
	readonly fallback?: string;
}

const toIso = (value: string | number | Date): string | null => {
	try {
		const d = value instanceof Date ? value : new Date(value);
		if (Number.isNaN(d.getTime())) return null;
		return d.toISOString();
	} catch {
		return null;
	}
};

export const RelativeTime = ({
	value,
	className,
	title,
	refreshMs = 60_000,
	fallback = "",
}: RelativeTimeProps) => {
	const [mounted, setMounted] = useState(false);
	const [, forceTick] = useState(0);

	useEffect(() => {
		setMounted(true);
		if (refreshMs <= 0) return;
		const interval = setInterval(() => forceTick((n) => n + 1), refreshMs);
		return () => clearInterval(interval);
	}, [refreshMs]);

	if (!value) {
		return (
			<time className={cn("tabular-nums", className)} title={title}>
				{fallback}
			</time>
		);
	}

	const iso = toIso(value);
	const text = mounted ? formatRelativeTime(value) : fallback;

	return (
		<time
			className={cn("tabular-nums", className)}
			dateTime={iso ?? undefined}
			title={title}
			suppressHydrationWarning
		>
			{text}
		</time>
	);
};
