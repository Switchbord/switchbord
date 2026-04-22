"use client";

import { cn } from "@repo/design-system/lib/utils";
import { AlertTriangleIcon, CheckCircleIcon, ClockIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

// ─── BORD-139: SLA indicator — time remaining or BREACHED badge ───

export interface SLAIndicatorProps {
	/** ISO timestamp of the SLA deadline */
	slaDeadline: string | null | undefined;
	/** Whether the SLA has been breached */
	slaBreached: boolean | null | undefined;
	/** Whether first response has been made */
	slaFirstResponseAt: string | null | undefined;
	/** Size variant */
	size?: "sm" | "md";
}

const formatTimeRemaining = (ms: number): string => {
	if (ms <= 0) return "0m";
	const minutes = Math.floor(ms / (60 * 1000));
	const hours = Math.floor(minutes / 60);
	const days = Math.floor(hours / 24);

	if (days > 0) return `${days}d ${hours % 24}h`;
	if (hours > 0) return `${hours}h ${minutes % 60}m`;
	return `${minutes}m`;
};

export const SLAIndicator = ({
	slaDeadline,
	slaBreached,
	slaFirstResponseAt,
	size = "sm",
}: SLAIndicatorProps) => {
	// BORD-351: SLA text is computed from Date.now(), which differs between
	// server and client. Gate render until after mount to avoid React #418
	// hydration mismatch when this renders inside the SSR inbox sidebar.
	const [mounted, setMounted] = useState(false);
	useEffect(() => {
		setMounted(true);
	}, []);

	const { remaining, isBreached, isMet } = useMemo(() => {
		if (slaFirstResponseAt) {
			// First response already made
			return {
				remaining: 0,
				percentage: 100,
				isBreached: Boolean(slaBreached),
				isMet: !slaBreached,
			};
		}

		if (!slaDeadline) {
			return { remaining: 0, percentage: 100, isBreached: false, isMet: false };
		}

		const now = Date.now();
		const deadline = Date.parse(slaDeadline);
		const remaining = deadline - now;
		// We don't know when the SLA was set, so we estimate total duration
		// from deadline to "now" remaining. For color calculation, use remaining > 0.
		const isBreached = remaining <= 0 || Boolean(slaBreached);
		const percentage = isBreached ? 0 : 100; // Simplified; we don't have "created_at" in props

		return { remaining, percentage, isBreached, isMet: false };
	}, [slaDeadline, slaBreached, slaFirstResponseAt]);

	// No SLA applied
	if (!slaDeadline && !slaFirstResponseAt) {
		return null;
	}

	// BORD-351: defer render until mounted to keep SSR + hydration in sync.
	if (!mounted) return null;

	// First response met — show green check
	if (isMet && slaFirstResponseAt) {
		return (
			<span
				className={cn(
					"inline-flex items-center gap-1 rounded-full font-medium",
					size === "sm" ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-xs",
					"bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400",
				)}
			>
				<CheckCircleIcon className={size === "sm" ? "size-3" : "size-3.5"} />
				Met
			</span>
		);
	}

	// Breached — red badge
	if (isBreached) {
		return (
			<span
				className={cn(
					"inline-flex items-center gap-1 rounded-full font-medium",
					size === "sm" ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-xs",
					"bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-400",
				)}
			>
				<AlertTriangleIcon className={size === "sm" ? "size-3" : "size-3.5"} />
				BREACHED
			</span>
		);
	}

	// Time remaining — color based on percentage of time left
	// Since we don't have created_at, we use the remaining time heuristic:
	// >50% time remaining = green, 25-50% = amber, <25% = red
	const _totalEstimateMs = remaining > 0 ? remaining / 0.5 : 0; // Assume we're at 50% mark
	// Simpler: use raw remaining time thresholds
	const remainingMinutes = remaining / (60 * 1000);
	let colorClass: string;
	if (remainingMinutes > 30) {
		colorClass =
			"bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400";
	} else if (remainingMinutes > 10) {
		colorClass =
			"bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400";
	} else {
		colorClass = "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-400";
	}

	return (
		<span
			className={cn(
				"inline-flex items-center gap-1 rounded-full font-medium",
				size === "sm" ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-xs",
				colorClass,
			)}
		>
			<ClockIcon className={size === "sm" ? "size-3" : "size-3.5"} />
			{formatTimeRemaining(remaining)}
		</span>
	);
};
