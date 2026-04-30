"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { MessageSquareIcon, XIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { MsnPopupNotification } from "@/lib/msn-popup-notifications";

export const MsnPopupNotificationCard = ({
	notification,
	onDismiss,
}: {
	notification: MsnPopupNotification | null;
	onDismiss: () => void;
}) => {
	if (!notification) return null;

	return (
		<div className="pointer-events-none fixed right-4 bottom-4 z-50 w-[min(calc(100vw-2rem),22rem)] sm:right-6 sm:bottom-6">
			<div className="pointer-events-auto overflow-hidden rounded-xl border border-emerald-500/30 bg-card shadow-lg ring-1 ring-emerald-500/10 animate-in slide-in-from-bottom-4 fade-in duration-200 dark:border-emerald-500/25">
				<div className="flex items-center gap-2 border-b border-emerald-500/20 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300">
					<span className="flex size-6 items-center justify-center rounded-md bg-emerald-600 text-white shadow-sm dark:bg-emerald-500 dark:text-emerald-950">
						<MessageSquareIcon className="size-3.5" />
					</span>
					<span className="truncate">New WhatsApp message</span>
					<Button
						aria-label="Dismiss notification"
						className="ml-auto size-6 text-emerald-800 hover:bg-emerald-100 hover:text-emerald-900 dark:text-emerald-200 dark:hover:bg-emerald-500/20 dark:hover:text-emerald-100"
						onClick={onDismiss}
						size="icon"
						variant="ghost"
					>
						<XIcon className="size-3.5" />
					</Button>
				</div>
				<Link
					className="block p-4 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					href={notification.href as Route}
					onClick={onDismiss}
				>
					<div className="flex items-start gap-3">
						<div className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/20 bg-emerald-50 text-sm font-semibold text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200">
							{notification.title.slice(0, 1).toUpperCase()}
						</div>
						<div className="min-w-0 space-y-1">
							<p className="truncate text-sm font-semibold text-foreground">
								{notification.title}
							</p>
							<p className="line-clamp-2 text-sm text-muted-foreground">
								{notification.body}
							</p>
							<p className="pt-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
								Open conversation
							</p>
						</div>
					</div>
				</Link>
			</div>
		</div>
	);
};
