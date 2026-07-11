"use client";

import { RefreshCwIcon, WifiOffIcon } from "lucide-react";
import type { RealtimeConnectionStatus } from "@/hooks/use-realtime-keepalive";

// ─────────────────────────────────────────────────────────────────────────────
// InboxConnectionBanner
//
// A non-layout-shifting status indicator. Reconnects are deliberately quiet:
// an emerald refresh glyph appears at the top right without moving the chat
// pane. An offline state remains explicit because it requires operator action.
//
// Renders nothing when connected (the steady state), so it adds no chrome in
// the common case.
// ─────────────────────────────────────────────────────────────────────────────

export const InboxConnectionBanner = ({
	status,
	reconnectingLabel,
	offlineLabel,
}: {
	readonly status: RealtimeConnectionStatus;
	readonly reconnectingLabel: string;
	readonly offlineLabel: string;
}) => {
	if (status === "connected" || status === "connecting") return null;

	const offline = status === "offline";

	return (
		<div
			aria-live="polite"
			className="pointer-events-none fixed top-4 right-4 z-50 sm:top-6 sm:right-6"
			data-testid="inbox-connection-banner"
			data-status={status}
			role="status"
		>
			{offline ? (
				<div className="flex items-center gap-2 rounded-full border border-destructive/25 bg-background/95 px-3 py-1.5 text-destructive text-xs font-medium shadow-md backdrop-blur">
					<WifiOffIcon className="size-3.5" />
					<span>{offlineLabel}</span>
				</div>
			) : (
				<>
					<RefreshCwIcon
						aria-label={reconnectingLabel}
						className="size-5 text-emerald-500 drop-shadow-[0_1px_2px_rgba(5,150,105,0.42)] motion-reduce:animate-none"
						style={{ animation: "spin 0.666666667s linear infinite" }}
					/>
					<span className="sr-only">{reconnectingLabel}</span>
				</>
			)}
		</div>
	);
};
