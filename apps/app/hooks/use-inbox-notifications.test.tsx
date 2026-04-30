import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const storePrefs = (prefs: Partial<NotificationPrefs>) => {
	localStorage.setItem(
		"switchbord.notifications",
		JSON.stringify({ ...defaultPrefs, ...prefs }),
	);
};

describe("shouldDisplayMsnPopupNotification", () => {
	it("allows the MSN popup only when the tab is hidden or unfocused", () => {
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

	it("sets popupNotification for an inbound notification when the document is hidden", () => {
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

	it("does not set popupNotification for focused visible tabs but still increments unread and plays sound", () => {
		setVisibility({ hasFocus: true, hidden: false });
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", popupNotification);
		});

		expect(result.current.popupNotification).toBeNull();
		expect(result.current.unreadCount).toBe(1);
		expect(playNotificationSoundMock).toHaveBeenCalledWith("ding");
	});

	it("suppresses popup, sound, and unread updates for the selected conversation", () => {
		setVisibility({ hasFocus: false, hidden: true });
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
