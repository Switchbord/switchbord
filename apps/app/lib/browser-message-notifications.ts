import type { MsnPopupNotification } from "./msn-popup-notifications";

export type BrowserNotificationPermission =
	| NotificationPermission
	| "unsupported";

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
		if (window.Notification.permission !== "default") {
			return window.Notification.permission;
		}
		return window.Notification.requestPermission();
	};

export const showBrowserMessageNotification = (
	notification: MsnPopupNotification,
): boolean => {
	if (typeof window === "undefined" || !("Notification" in window)) {
		return false;
	}
	if (window.Notification.permission !== "granted") {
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
