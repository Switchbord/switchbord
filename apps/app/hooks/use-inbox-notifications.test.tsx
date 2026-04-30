import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MsnPopupNotification } from "@/lib/msn-popup-notifications";
import { useInboxNotifications } from "./use-inbox-notifications";

const playNotificationSound = vi.fn();

vi.mock("@/lib/notification-sounds", () => ({
	playNotificationSound: (...args: unknown[]) => playNotificationSound(...args),
	previewSound: vi.fn(),
	warmAudioContext: vi.fn(),
}));

vi.mock("@/lib/favicon-badge", () => ({
	startFaviconBadge: vi.fn(),
	stopFaviconBadge: vi.fn(),
}));

const notification: MsnPopupNotification = {
	id: "conversation-1:message-1",
	conversationId: "conversation-1",
	title: "Customer",
	body: "Latest inbound",
	href: "/inbox?conversation=conversation-1",
};

describe("useInboxNotifications", () => {
	afterEach(() => {
		localStorage.clear();
		playNotificationSound.mockClear();
		vi.restoreAllMocks();
	});

	it("plays sound for eligible inbound messages even when popup data is unavailable", () => {
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", null);
		});

		expect(playNotificationSound).toHaveBeenCalledWith("ding");
		expect(result.current.unreadCount).toBe(1);
		expect(result.current.popupNotification).toBeNull();
	});

	it("can suppress sound while still allowing explicit unread bookkeeping", () => {
		const { result } = renderHook(() => useInboxNotifications(null));

		act(() => {
			result.current.onInboundMessage("conversation-1", notification, {
				playSound: false,
			});
		});

		expect(playNotificationSound).not.toHaveBeenCalled();
		expect(result.current.unreadCount).toBe(1);
	});
});
