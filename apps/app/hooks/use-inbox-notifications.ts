"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { startFaviconBadge, stopFaviconBadge } from "@/lib/favicon-badge";
import {
	loadNotificationPrefs,
	type NotificationPrefs,
	saveNotificationPrefs,
} from "@/lib/notification-prefs";
import {
	playNotificationSound,
	previewSound,
	type SoundVariant,
} from "@/lib/notification-sounds";

interface InboxNotificationState {
	unreadCount: number;
	prefs: NotificationPrefs;
	setPrefs: (next: NotificationPrefs) => void;
	previewSound: (variant: SoundVariant) => void;
	onInboundMessage: (conversationId: string | null) => void;
}

/** Hook that manages inbound-message notifications (audio + visual). */
export function useInboxNotifications(
	selectedConversationId: string | null,
): InboxNotificationState {
	const [unreadCount, setUnreadCount] = useState(0);
	const [prefs, setPrefsState] = useState<NotificationPrefs>(
		loadNotificationPrefs,
	);

	const selectedIdRef = useRef(selectedConversationId);

	useEffect(() => {
		selectedIdRef.current = selectedConversationId;
	}, [selectedConversationId]);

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
		(conversationId: string | null) => {
			// Don't notify for the currently open conversation
			if (conversationId && selectedIdRef.current === conversationId) {
				return;
			}

			// Only notify when tab is not focused
			if (!document.hidden) {
				return;
			}

			setUnreadCount((prev) => prev + 1);

			if (prefs.soundEnabled) {
				playNotificationSound(prefs.soundVariant);
			}
		},
		[prefs.soundEnabled, prefs.soundVariant],
	);

	const setPrefs = useCallback((next: NotificationPrefs) => {
		setPrefsState(next);
		saveNotificationPrefs(next);
	}, []);

	return {
		unreadCount,
		prefs,
		setPrefs,
		previewSound,
		onInboundMessage,
	};
}

export type { NotificationPrefs, SoundVariant };
