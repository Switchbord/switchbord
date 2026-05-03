import type { MsnPopupNotification } from "./msn-popup-notifications";

const DEVICE_RECORD_STORAGE_KEY = "switchbord.notificationDevice";

export type BrowserNotificationPermission =
	| NotificationPermission
	| "unsupported";

export interface BrowserNotificationDeviceRecord {
	readonly permission: BrowserNotificationPermission;
	readonly grantedAt?: string;
	readonly deniedAt?: string;
	readonly lastPromptedAt?: string;
	readonly updatedAt: string;
}

export const loadBrowserNotificationDeviceRecord =
	(): BrowserNotificationDeviceRecord | null => {
		if (typeof window === "undefined") {
			return null;
		}
		try {
			const raw = window.localStorage.getItem(DEVICE_RECORD_STORAGE_KEY);
			return raw ? (JSON.parse(raw) as BrowserNotificationDeviceRecord) : null;
		} catch {
			return null;
		}
	};

export const saveBrowserNotificationDeviceRecord = (
	permission: BrowserNotificationPermission,
): BrowserNotificationDeviceRecord => {
	const now = new Date().toISOString();
	const previous = loadBrowserNotificationDeviceRecord();
	const next: BrowserNotificationDeviceRecord = {
		...previous,
		permission,
		grantedAt:
			permission === "granted" ? (previous?.grantedAt ?? now) : undefined,
		deniedAt: permission === "denied" ? now : previous?.deniedAt,
		lastPromptedAt: now,
		updatedAt: now,
	};
	try {
		window.localStorage.setItem(
			DEVICE_RECORD_STORAGE_KEY,
			JSON.stringify(next),
		);
	} catch {
		// Device-level notification state is best-effort only.
	}
	return next;
};

export const hasGrantedBrowserNotificationDeviceRecord = () =>
	loadBrowserNotificationDeviceRecord()?.permission === "granted";

export const getBrowserMessageNotificationPermission =
	(): BrowserNotificationPermission => {
		if (typeof window === "undefined" || !("Notification" in window)) {
			return "unsupported";
		}
		return window.Notification.permission;
	};

export const requestBrowserMessageNotificationPermission =
	async (): Promise<BrowserNotificationPermission> => {
		if (typeof window === "undefined" || !("Notification" in window)) {
			return "unsupported";
		}
		const permission =
			window.Notification.permission !== "default"
				? window.Notification.permission
				: await window.Notification.requestPermission();
		saveBrowserNotificationDeviceRecord(permission);
		return permission;
	};

export const showBrowserMessageNotification = (
	notification: MsnPopupNotification,
): boolean => {
	if (typeof window === "undefined" || !("Notification" in window)) {
		return false;
	}
	if (
		window.Notification.permission !== "granted" ||
		!hasGrantedBrowserNotificationDeviceRecord()
	) {
		return false;
	}

	try {
		const browserNotification = new window.Notification(notification.title, {
			body: notification.body,
			icon: "/switchbord_icon_transparent.png",
			badge: "/switchbord_icon_transparent.png",
			tag: `switchbord-message-${notification.conversationId}`,
		});
		browserNotification.onclick = () => {
			window.focus();
			window.location.href = notification.href;
			browserNotification.close();
		};
		return true;
	} catch {
		return false;
	}
};
