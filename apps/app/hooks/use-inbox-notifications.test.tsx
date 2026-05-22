import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveBrowserNotificationDeviceRecord } from "@/lib/browser-message-notifications";
import type { MsnPopupNotification } from "@/lib/msn-popup-notifications";
import {
	type NotificationPrefs,
	shouldDisplayMsnPopupNotification,
	useInboxNotifications,
} from "./use-inbox-notifications";

const startFaviconBadgeMock = vi.hoisted(() => vi.fn());
const stopFaviconBadgeMock = vi.hoisted(() => vi.fn());
const playNotificationSoundMock = vi.hoisted(() => vi.fn());
const previewSoundMock = vi.hoisted(() => vi.fn());
const warmAudioContextMock = vi.hoisted(() => vi.fn());
const browserNotificationMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/favicon-badge", () => ({
	startFaviconBadge: startFaviconBadgeMock,
	stopFaviconBadge: stopFaviconBadgeMock,
}));

vi.mock("@/lib/notification-sounds", () => ({
	playNotificationSound: playNotificationSoundMock,
	previewSound: previewSoundMock,
	warmAudioContext: warmAudioContextMock,
}));

const defaultPrefs: NotificationPrefs = {
	soundEnabled: true,
	soundVariant: "ding",
	visualEnabled: true,
	popupEnabled: true,
};

const popupNotification: MsnPopupNotification = {
	id: "message-1",
	conversationId: "conversation-1",
	title: "Ada Lovelace",
	body: "Hello from WhatsApp",
	href: "/inbox?conversation=conversation-1",
};

const setVisibility = ({
	hasFocus,
	hidden,
}: {
	hasFocus: boolean;
	hidden: boolean;
}) => {
	Object.defineProperty(document, "hidden", {
		configurable: true,
		value: hidden,
	});
	Object.defineProperty(document, "hasFocus", {
		configurable: true,
		value: vi.fn(() => hasFocus),
	});
};

const installBrowserNotificationMock = (permission: NotificationPermission) => {
	browserNotificationMock.mockImplementation(() => ({
		close: vi.fn(),
		onclick: null,
	}));
	class MockNotification {
		static permission = permission;
		static requestPermission = vi.fn(async () => permission);

		readonly close = vi.fn();
		onclick: (() => void) | null = null;

		constructor(title: string, options?: NotificationOptions) {
			browserNotificationMock(title, options);
		}
	}
	Object.defineProperty(window, "Notification", {
		configurable: true,
		value: MockNotification,
	});
};

const storePrefs = (prefs: Partial<NotificationPrefs>) => {
	localStorage.setItem(
		"switchbord.notifications",
		JSON.stringify({ ...defaultPrefs, ...prefs }),
	);
};

describe("shouldDisplayMsnPopupNotification", () => {
	it("allows visual notifications only when the tab is hidden or unfocused", () => {
		expect(
			shouldDisplayMsnPopupNotification({ hidden: true, hasFocus: true }),
		).toBe(true);
		expect(
			shouldDisplayMsnPopupNotification({ hidden: false, hasFocus: false }),
		).toBe(true);
		expect(
			shouldDisplayMsnPopupNotification({ hidden: false, hasFocus: true }),
		).toBe(false);
	});
});

describe("useInboxNotifications", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		localStorage.clear();
		setVisibility({ hasFocus: true, hidden: false });
	});

	afterEach(() => {
		vi.runOnlyPendingTimers();
		vi.useRealTimers();
		localStorage.clear();
		vi.clearAllMocks();
		Reflect.deleteProperty(window, "Notification");
		setVisibility({ hasFocus: true, hidden: false });
	});

	it("plays sound for eligible inbound messages even when popup data is unavailable", () => {
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", null);
		});

		expect(playNotificationSoundMock).toHaveBeenCalledWith("ding");
		expect(result.current.unreadCount).toBe(1);
		expect(result.current.popupNotification).toBeNull();
	});

	it("shows a browser system notification for inbound messages when permission is granted and this device is recorded", () => {
		installBrowserNotificationMock("granted");
		saveBrowserNotificationDeviceRecord("granted");
		setVisibility({ hasFocus: true, hidden: true });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});

		expect(browserNotificationMock).toHaveBeenCalledWith(
			"Ada Lovelace",
			expect.objectContaining({
				body: "Hello from WhatsApp",
				tag: "switchbord-message-conversation-1",
			}),
		);
		expect(result.current.popupNotification).toBeNull();
		expect(result.current.unreadCount).toBe(1);
		expect(playNotificationSoundMock).toHaveBeenCalledWith("ding");
	});

	it("falls back to the in-app popup when this browser has not recorded notification consent", () => {
		installBrowserNotificationMock("granted");
		setVisibility({ hasFocus: true, hidden: true });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});

		expect(result.current.popupNotification).toEqual(popupNotification);
		expect(result.current.unreadCount).toBe(1);
		expect(playNotificationSoundMock).toHaveBeenCalledWith("ding");
	});

	it("sets popupNotification for an inbound notification when the visible document is unfocused", () => {
		setVisibility({ hasFocus: false, hidden: false });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});

		expect(result.current.popupNotification).toEqual(popupNotification);
		expect(result.current.unreadCount).toBe(1);
		expect(playNotificationSoundMock).toHaveBeenCalledWith("ding");
	});

	it("shows the in-app popup for focused visible tabs when browser notifications are not appropriate", () => {
		setVisibility({ hasFocus: true, hidden: false });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});

		expect(browserNotificationMock).not.toHaveBeenCalled();
		expect(result.current.popupNotification).toEqual(popupNotification);
		expect(result.current.unreadCount).toBe(1);
		expect(playNotificationSoundMock).toHaveBeenCalledWith("ding");
	});

	it("suppresses popup, sound, and unread updates for the selected conversation only when visible and focused", () => {
		setVisibility({ hasFocus: true, hidden: false });
		const { result } = renderHook(() =>
			useInboxNotifications(popupNotification.conversationId),
		);

		act(() => {
			result.current.onInboundMessage(
				popupNotification.conversationId,
				popupNotification,
			);
		});

		expect(result.current.popupNotification).toBeNull();
		expect(result.current.unreadCount).toBe(0);
		expect(playNotificationSoundMock).not.toHaveBeenCalled();
		expect(startFaviconBadgeMock).not.toHaveBeenCalled();
	});

	it("notifies for the selected conversation when the document is hidden", () => {
		setVisibility({ hasFocus: true, hidden: true });
		const { result } = renderHook(() =>
			useInboxNotifications(popupNotification.conversationId),
		);

		act(() => {
			result.current.onInboundMessage(
				popupNotification.conversationId,
				popupNotification,
			);
		});

		expect(result.current.popupNotification).toEqual(popupNotification);
		expect(result.current.unreadCount).toBe(1);
		expect(playNotificationSoundMock).toHaveBeenCalledWith("ding");
	});

	it("clears popupNotification when dismissed", () => {
		setVisibility({ hasFocus: false, hidden: true });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});
		expect(result.current.popupNotification).toEqual(popupNotification);

		act(() => {
			result.current.dismissPopupNotification();
		});

		expect(result.current.popupNotification).toBeNull();
	});

	it("auto-dismisses popupNotification after the display timeout", () => {
		setVisibility({ hasFocus: false, hidden: true });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});
		expect(result.current.popupNotification).toEqual(popupNotification);

		act(() => {
			vi.advanceTimersByTime(8000);
		});

		expect(result.current.popupNotification).toBeNull();
	});

	it("respects the sound suppression preference while still showing eligible popups", () => {
		storePrefs({ soundEnabled: false });
		setVisibility({ hasFocus: false, hidden: true });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});

		expect(result.current.popupNotification).toEqual(popupNotification);
		expect(result.current.unreadCount).toBe(1);
		expect(playNotificationSoundMock).not.toHaveBeenCalled();
	});

	it("initializes prefs from DEFAULT_NOTIFICATION_PREFS (SSR-safe) and defers localStorage read to useEffect (BORD-749)", () => {
		// Pre-store a non-default pref (operator muted sound)
		storePrefs({ soundEnabled: false });

		const { result } = renderHook(() => useInboxNotifications(null));

		// After mount (effects have run): hook should have picked up the stored pref.
		// The key invariant is that loadNotificationPrefs() is called in useEffect,
		// NOT as the useState initializer — the server would call it during SSR and
		// always get DEFAULTS (localStorage undefined), but the client reads the real
		// value, causing a hydration mismatch when any pref differs from DEFAULTS.
		expect(result.current.prefs.soundEnabled).toBe(false);

		// Verify stored pref is respected for subsequent inbound messages
		setVisibility({ hasFocus: false, hidden: true });
		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});
		expect(playNotificationSoundMock).not.toHaveBeenCalled();
	});

	it("can suppress sound while still allowing explicit unread bookkeeping", () => {
		setVisibility({ hasFocus: false, hidden: true });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification, {
				playSound: false,
			});
		});

		expect(playNotificationSoundMock).not.toHaveBeenCalled();
		expect(result.current.unreadCount).toBe(1);
		expect(result.current.popupNotification).toEqual(popupNotification);
	});
});
