import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	INBOX_IDLE_REFRESH_AFTER_MS,
	INBOX_IDLE_REFRESH_CHECK_MS,
	type RefreshConversations,
	useInboxIdleRefresh,
} from "./use-inbox-idle-refresh";

describe("useInboxIdleRefresh", () => {
	let refreshConversations: ReturnType<typeof vi.fn<RefreshConversations>>;
	let selectedConversationId: string | null;

	const renderIdleRefresh = () =>
		renderHook(() =>
			useInboxIdleRefresh({
				refreshConversations,
				getSelectedConversationId: () => selectedConversationId,
			}),
		);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-05-25T12:00:00.000Z"));
		refreshConversations = vi.fn();
		selectedConversationId = null;
		Object.defineProperty(document, "hidden", {
			configurable: true,
			value: false,
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("does not refresh before the inbox has been idle for 15 minutes", () => {
		renderIdleRefresh();

		act(() => {
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS - 1);
		});

		expect(refreshConversations).not.toHaveBeenCalled();
	});

	it("refreshes the list and selected conversation after 15 minutes of inactivity", () => {
		selectedConversationId = "conv-1";
		renderIdleRefresh();

		act(() => {
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS);
		});

		expect(refreshConversations).toHaveBeenCalledTimes(2);
		expect(refreshConversations).toHaveBeenNthCalledWith(1);
		expect(refreshConversations).toHaveBeenNthCalledWith(2, ["conv-1"]);
	});

	it("does not refresh repeatedly each minute after one idle refresh", () => {
		renderIdleRefresh();

		act(() => {
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS);
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_CHECK_MS * 3);
		});

		expect(refreshConversations).toHaveBeenCalledTimes(1);
	});

	it("resets the idle window after operator activity", () => {
		renderIdleRefresh();

		act(() => {
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS - 1_000);
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "j" }));
			vi.advanceTimersByTime(2_000);
		});

		expect(refreshConversations).not.toHaveBeenCalled();
	});

	it("does not refresh while the tab remains hidden", () => {
		renderIdleRefresh();

		act(() => {
			Object.defineProperty(document, "hidden", {
				configurable: true,
				value: true,
			});
			document.dispatchEvent(new Event("visibilitychange"));
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS + 1_000);
		});

		expect(refreshConversations).not.toHaveBeenCalled();
	});

	it("refreshes when a hidden tab wakes after 15 minutes", () => {
		selectedConversationId = "conv-2";
		renderIdleRefresh();

		act(() => {
			Object.defineProperty(document, "hidden", {
				configurable: true,
				value: true,
			});
			document.dispatchEvent(new Event("visibilitychange"));
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS + 1_000);
			Object.defineProperty(document, "hidden", {
				configurable: true,
				value: false,
			});
			document.dispatchEvent(new Event("visibilitychange"));
		});

		expect(refreshConversations).toHaveBeenCalledTimes(2);
		expect(refreshConversations).toHaveBeenNthCalledWith(1);
		expect(refreshConversations).toHaveBeenNthCalledWith(2, ["conv-2"]);
	});

	it("refreshes when the hook mounts into an already-hidden tab and later wakes", () => {
		selectedConversationId = "conv-hidden";
		Object.defineProperty(document, "hidden", {
			configurable: true,
			value: true,
		});
		renderIdleRefresh();

		act(() => {
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS + 1_000);
			Object.defineProperty(document, "hidden", {
				configurable: true,
				value: false,
			});
			document.dispatchEvent(new Event("visibilitychange"));
		});

		expect(refreshConversations).toHaveBeenCalledTimes(2);
		expect(refreshConversations).toHaveBeenNthCalledWith(1);
		expect(refreshConversations).toHaveBeenNthCalledWith(2, ["conv-hidden"]);
	});

	it("does not double-refresh when visibilitychange and focus both fire on wake", () => {
		selectedConversationId = "conv-focus";
		renderIdleRefresh();

		act(() => {
			Object.defineProperty(document, "hidden", {
				configurable: true,
				value: true,
			});
			document.dispatchEvent(new Event("visibilitychange"));
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS + 1_000);
			Object.defineProperty(document, "hidden", {
				configurable: true,
				value: false,
			});
			document.dispatchEvent(new Event("visibilitychange"));
			window.dispatchEvent(new FocusEvent("focus"));
		});

		expect(refreshConversations).toHaveBeenCalledTimes(2);
		expect(refreshConversations).toHaveBeenNthCalledWith(1);
		expect(refreshConversations).toHaveBeenNthCalledWith(2, ["conv-focus"]);
	});

	it("cleans up interval and listeners on unmount", () => {
		const { unmount } = renderIdleRefresh();

		unmount();

		act(() => {
			vi.advanceTimersByTime(INBOX_IDLE_REFRESH_AFTER_MS);
			window.dispatchEvent(new FocusEvent("focus"));
		});

		expect(refreshConversations).not.toHaveBeenCalled();
	});
});
