"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { showBrowserMessageNotification } from "@/lib/browser-message-notifications";
import { startFaviconBadge, stopFaviconBadge } from "@/lib/favicon-badge";
import type { MsnPopupNotification } from "@/lib/msn-popup-notifications";
import {
	DEFAULT_NOTIFICATION_PREFS,
	loadNotificationPrefs,
	type NotificationPrefs,
	saveNotificationPrefs,
} from "@/lib/notification-prefs";
import {
	playNotificationSound,
	previewSound,
	type SoundVariant,
	warmAudioContext,
} from "@/lib/notification-sounds";

interface InboxNotificationState {
	unreadCount: number;
	prefs: NotificationPrefs;
	setPrefs: (next: NotificationPrefs) => void;
	previewSound: (variant: SoundVariant) => void;
	warmAudio: () => void;
	popupNotification: MsnPopupNotification | null;
	dismissPopupNotification: () => void;
	onInboundMessage: (
		conversationId: string | null,
		notification?: MsnPopupNotification | null,
		options?: { playSound?: boolean },
	) => void;
}

export const shouldDisplayMsnPopupNotification = ({
	hasFocus,
	hidden,
}: {
	hasFocus: boolean;
	hidden: boolean;
}) => hidden || !hasFocus;

/** Hook that manages inbound-message notifications (audio + visual). */
export function useInboxNotifications(
	selectedConversationId: string | null,
): InboxNotificationState {
	const [unreadCount, setUnreadCount] = useState(0);
	// BORD-749: initialize with DEFAULT_NOTIFICATION_PREFS (SSR-safe) so server
	// and client first-paint agree on the pref values. Reading from localStorage
	// directly in the useState initializer runs during SSR (where localStorage is
	// undefined), falls through to DEFAULTS, but the client then reads the stored
	// value — producing a hydration mismatch when the operator has changed any pref
	// (e.g. muted sound). Pattern mirrors useSendMode (BORD-348).
	const [prefs, setPrefsState] = useState<NotificationPrefs>(
		DEFAULT_NOTIFICATION_PREFS,
	);

	// Load stored prefs from localStorage after mount (deferred to avoid SSR mismatch).
	useEffect(() => {
		setPrefsState(loadNotificationPrefs());
	}, []);
	const [popupNotification, setPopupNotification] =
		useState<MsnPopupNotification | null>(null);

	const selectedIdRef = useRef(selectedConversationId);
	const prefsRef = useRef(prefs);

	useEffect(() => {
		selectedIdRef.current = selectedConversationId;
	}, [selectedConversationId]);

	useEffect(() => {
		prefsRef.current = prefs;
	}, [prefs]);

	// Handle visibility change: reset badge when user returns to tab
	useEffect(() => {
		const onVisible = () => {
			if (!document.hidden) {
				setUnreadCount(0);
				stopFaviconBadge();
			}
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => document.removeEventListener("visibilitychange", onVisible);
	}, []);

	// Manage favicon badge based on unread count
	useEffect(() => {
		if (unreadCount === 0 || !prefs.visualEnabled) {
			stopFaviconBadge();
			return;
		}
		startFaviconBadge(unreadCount);
		return () => {
			stopFaviconBadge();
		};
	}, [unreadCount, prefs.visualEnabled]);

	/** Called when a new message arrives. */
	const onInboundMessage = useCallback(
		(
			conversationId: string | null,
			notification?: MsnPopupNotification | null,
			options?: { playSound?: boolean },
		) => {
			const isVisibleAndFocused =
				typeof document !== "undefined" &&
				!document.hidden &&
				document.hasFocus();

			// Don't notify for the currently open conversation only when the
			// operator is actively looking at the inbox. If the tab/window is
			// hidden or unfocused, the selected thread still needs a notification.
			if (
				conversationId &&
				selectedIdRef.current === conversationId &&
				isVisibleAndFocused
			) {
				return;
			}

			const currentPrefs = prefsRef.current;
			setUnreadCount((prev) => prev + 1);

			const shouldUseSystemNotification =
				typeof document !== "undefined" &&
				shouldDisplayMsnPopupNotification({
					hasFocus: document.hasFocus(),
					hidden: document.hidden,
				});
			if (currentPrefs.popupEnabled && notification) {
				const shownByBrowser = shouldUseSystemNotification
					? showBrowserMessageNotification(notification)
					: false;
				if (!shownByBrowser) {
					setPopupNotification(notification);
				}
			}

			if (currentPrefs.soundEnabled && options?.playSound !== false) {
				playNotificationSound(currentPrefs.soundVariant);
			}
		},
		[],
	);

	const dismissPopupNotification = useCallback(() => {
		setPopupNotification(null);
	}, []);

	useEffect(() => {
		if (!popupNotification) return;
		const handle = window.setTimeout(() => {
			setPopupNotification(null);
		}, 8000);
		return () => window.clearTimeout(handle);
	}, [popupNotification]);

	const setPrefs = useCallback((next: NotificationPrefs) => {
		setPrefsState(next);
		saveNotificationPrefs(next);
	}, []);

	return {
		unreadCount,
		prefs,
		setPrefs,
		previewSound,
		warmAudio: warmAudioContext,
		popupNotification,
		dismissPopupNotification,
		onInboundMessage,
	};
}

export type { NotificationPrefs, SoundVariant };
