"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { Card, CardContent } from "@repo/design-system/components/ui/card";
import { ChevronDownIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { shouldDisplayMsnPopupNotification } from "@/hooks/use-inbox-notifications";
import {
	type BrowserNotificationDeviceRecord,
	type BrowserNotificationPermission,
	getBrowserMessageNotificationPermission,
	loadBrowserNotificationDeviceRecord,
} from "@/lib/browser-message-notifications";
import {
	loadNotificationPrefs,
	type NotificationPrefs,
} from "@/lib/notification-prefs";
import { previewSound } from "@/lib/notification-sounds";

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

function permissionColor(
	p: BrowserNotificationPermission,
):
	| "text-green-600 dark:text-green-400"
	| "text-amber-600 dark:text-amber-400"
	| "text-muted-foreground"
	| "text-red-600 dark:text-red-400" {
	switch (p) {
		case "granted":
			return "text-green-600 dark:text-green-400";
		case "denied":
			return "text-amber-600 dark:text-amber-400";
		case "default":
			return "text-muted-foreground";
		default:
			return "text-red-600 dark:text-red-400";
	}
}

function Row({
	label,
	value,
	className,
}: {
	label: string;
	value: string;
	className?: string;
}) {
	return (
		<div className="flex items-center justify-between gap-4 text-sm">
			<span className="text-muted-foreground">{label}</span>
			<span className={className ?? "text-foreground font-mono"}>{value}</span>
		</div>
	);
}

/* ------------------------------------------------------------------ */
/*  Component                                                         */
/* ------------------------------------------------------------------ */

export function NotificationDiagnostics() {
	const [open, setOpen] = useState(false);

	/* ---- live state ---- */
	const [browserPerm, setBrowserPerm] =
		useState<BrowserNotificationPermission>("unsupported");
	const [deviceRecord, setDeviceRecord] =
		useState<BrowserNotificationDeviceRecord | null>(null);
	const [localPrefs, setLocalPrefs] = useState<NotificationPrefs | null>(null);
	const [tabHidden, setTabHidden] = useState(false);
	const [tabFocused, setTabFocused] = useState(true);
	const [shouldPopup, setShouldPopup] = useState(false);

	/* Read on mount + whenever panel opens */
	const refresh = useCallback(() => {
		setBrowserPerm(getBrowserMessageNotificationPermission());
		setDeviceRecord(loadBrowserNotificationDeviceRecord());
		setLocalPrefs(loadNotificationPrefs());
		if (typeof document !== "undefined") {
			setTabHidden(document.hidden);
			setTabFocused(document.hasFocus());
			setShouldPopup(
				shouldDisplayMsnPopupNotification({
					hasFocus: document.hasFocus(),
					hidden: document.hidden,
				}),
			);
		}
	}, []);

	useEffect(() => {
		refresh();
	}, [refresh]);

	/* Live-updating visibility */
	useEffect(() => {
		if (!open) return;
		const onVis = () => {
			setTabHidden(document.hidden);
			setTabFocused(document.hasFocus());
			setShouldPopup(
				shouldDisplayMsnPopupNotification({
					hasFocus: document.hasFocus(),
					hidden: document.hidden,
				}),
			);
		};
		const onFocus = () => {
			setTabFocused(true);
			setShouldPopup(
				shouldDisplayMsnPopupNotification({
					hasFocus: true,
					hidden: document.hidden,
				}),
			);
		};
		const onBlur = () => {
			setTabFocused(false);
			setShouldPopup(
				shouldDisplayMsnPopupNotification({
					hasFocus: false,
					hidden: document.hidden,
				}),
			);
		};
		document.addEventListener("visibilitychange", onVis);
		window.addEventListener("focus", onFocus);
		window.addEventListener("blur", onBlur);
		return () => {
			document.removeEventListener("visibilitychange", onVis);
			window.removeEventListener("focus", onFocus);
			window.removeEventListener("blur", onBlur);
		};
	}, [open]);

	return (
		<Card className="border-border/70">
			<button
				type="button"
				className="flex w-full items-center justify-between px-6 py-4 text-left"
				onClick={() => {
					setOpen((prev) => !prev);
					if (!open) refresh();
				}}
			>
				<span className="text-sm font-medium text-muted-foreground">
					Notification diagnostics
				</span>
				<ChevronDownIcon
					className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
				/>
			</button>

			{open && (
				<CardContent className="space-y-5 pt-0">
					{/* A – Browser permission */}
					<section className="space-y-1">
						<h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							Browser Permission
						</h4>
						<Row
							label="Status"
							value={browserPerm}
							className={`font-mono ${permissionColor(browserPerm)}`}
						/>
					</section>

					{/* B – Device record */}
					<section className="space-y-1">
						<h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							Device Record
						</h4>
						{deviceRecord ? (
							<>
								<Row label="permission" value={deviceRecord.permission} />
								<Row label="grantedAt" value={deviceRecord.grantedAt ?? "—"} />
								<Row label="deniedAt" value={deviceRecord.deniedAt ?? "—"} />
								<Row
									label="lastPromptedAt"
									value={deviceRecord.lastPromptedAt ?? "—"}
								/>
								<Row label="updatedAt" value={deviceRecord.updatedAt} />
							</>
						) : (
							<p className="text-sm text-muted-foreground italic">
								No device record
							</p>
						)}
					</section>

					{/* C – Local prefs */}
					<section className="space-y-1">
						<h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							Local Notification Preferences
						</h4>
						{localPrefs ? (
							<>
								<Row
									label="soundEnabled"
									value={String(localPrefs.soundEnabled)}
								/>
								<Row label="soundVariant" value={localPrefs.soundVariant} />
								<Row
									label="visualEnabled"
									value={String(localPrefs.visualEnabled)}
								/>
								<Row
									label="popupEnabled"
									value={String(localPrefs.popupEnabled)}
								/>
							</>
						) : (
							<p className="text-sm text-muted-foreground italic">Not loaded</p>
						)}
					</section>

					{/* D – Tab visibility */}
					<section className="space-y-1">
						<h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							Tab Visibility
						</h4>
						<Row label="document.hidden" value={String(tabHidden)} />
						<Row label="document.hasFocus()" value={String(tabFocused)} />
						<div className="flex items-center justify-between gap-4 text-sm">
							<span className="text-muted-foreground">
								shouldDisplayMsnPopupNotification
							</span>
							<Badge variant={shouldPopup ? "default" : "secondary"}>
								{String(shouldPopup)}
							</Badge>
						</div>
					</section>

					{/* E – Test sound */}
					<section>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => previewSound("ding")}
						>
							Test notification sound
						</Button>
					</section>
				</CardContent>
			)}
		</Card>
	);
}
