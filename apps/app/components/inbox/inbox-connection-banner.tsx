"use client";

import { Loader2Icon, WifiOffIcon } from "lucide-react";
import type { RealtimeConnectionStatus } from "@/hooks/use-realtime-keepalive";

// ─────────────────────────────────────────────────────────────────────────────
// InboxConnectionBanner
//
// A thin, non-silent banner shown above the inbox when the realtime
// connection is reconnecting or offline. The whole point of the keepalive
// work is that the app must NEVER silently appear live while disconnected —
// this banner is the visible counterpart to the keepalive's reconnect logic.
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
			className={
				offline
					? "flex items-center justify-center gap-2 bg-destructive/10 px-3 py-1.5 text-destructive text-xs font-medium"
					: "flex items-center justify-center gap-2 bg-amber-500/10 px-3 py-1.5 text-amber-700 text-xs font-medium dark:text-amber-300"
			}
			data-testid="inbox-connection-banner"
			data-status={status}
			role="status"
		>
			{offline ? (
				<WifiOffIcon className="size-3.5" />
			) : (
				<Loader2Icon className="size-3.5 animate-spin" />
			)}
			<span>{offline ? offlineLabel : reconnectingLabel}</span>
		</div>
	);
};
