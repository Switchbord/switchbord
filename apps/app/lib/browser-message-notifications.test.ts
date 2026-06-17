import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type BrowserNotificationDeviceRecord,
	getBrowserMessageNotificationPermission,
	hasGrantedBrowserNotificationDeviceRecord,
	loadBrowserNotificationDeviceRecord,
	requestBrowserMessageNotificationPermission,
	saveBrowserNotificationDeviceRecord,
	showBrowserMessageNotification,
} from "./browser-message-notifications";
import type { MsnPopupNotification } from "./msn-popup-notifications";

const STORAGE_KEY = "switchbord.notificationDevice";

const browserNotificationMock = vi.hoisted(() => vi.fn());

const installBrowserNotificationMock = (permission: NotificationPermission) => {
	browserNotificationMock.mockClear();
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

const removeBrowserNotification = () => {
	Reflect.deleteProperty(window, "Notification");
};

const sampleNotification: MsnPopupNotification = {
	id: "msg-1",
	conversationId: "conv-1",
	title: "Alice",
	body: "Hey there!",
	href: "/inbox?conversation=conv-1",
};

describe("browser-message-notifications", () => {
	beforeEach(() => {
		localStorage.clear();
		removeBrowserNotification();
		vi.clearAllMocks();
	});

	afterEach(() => {
		localStorage.clear();
		removeBrowserNotification();
		vi.restoreAllMocks();
	});

	// ─── loadBrowserNotificationDeviceRecord ────────────────────────────

	describe("loadBrowserNotificationDeviceRecord", () => {
		it("returns null when localStorage is empty", () => {
			expect(loadBrowserNotificationDeviceRecord()).toBeNull();
		});

		it("returns parsed record when valid JSON exists", () => {
			const record: BrowserNotificationDeviceRecord = {
				permission: "granted",
				grantedAt: "2025-01-01T00:00:00.000Z",
				updatedAt: "2025-01-01T00:00:00.000Z",
			};
			localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
			expect(loadBrowserNotificationDeviceRecord()).toEqual(record);
		});

		it("returns null when localStorage contains invalid JSON", () => {
			localStorage.setItem(STORAGE_KEY, "not-json{{{");
			expect(loadBrowserNotificationDeviceRecord()).toBeNull();
		});

		it("returns null when localStorage.getItem throws", () => {
			vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
				throw new Error("Storage error");
			});
			expect(loadBrowserNotificationDeviceRecord()).toBeNull();
		});
	});

	// ─── saveBrowserNotificationDeviceRecord ────────────────────────────

	describe("saveBrowserNotificationDeviceRecord", () => {
		it("saves a 'granted' record with grantedAt timestamp", () => {
			const result = saveBrowserNotificationDeviceRecord("granted");
			expect(result.permission).toBe("granted");
			expect(result.grantedAt).toBeDefined();
			expect(result.updatedAt).toBeDefined();
			expect(result.lastPromptedAt).toBeDefined();

			const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
			expect(stored.permission).toBe("granted");
		});

		it("saves a 'denied' record with deniedAt timestamp", () => {
			const result = saveBrowserNotificationDeviceRecord("denied");
			expect(result.permission).toBe("denied");
			expect(result.deniedAt).toBeDefined();
			expect(result.grantedAt).toBeUndefined();
		});

		it("saves a 'default' record without grantedAt or deniedAt", () => {
			const result = saveBrowserNotificationDeviceRecord("default");
			expect(result.permission).toBe("default");
			expect(result.grantedAt).toBeUndefined();
			// deniedAt comes from previous record which is null here
			expect(result.deniedAt).toBeUndefined();
		});

		it("preserves existing grantedAt when saving 'granted' again", () => {
			const first = saveBrowserNotificationDeviceRecord("granted");
			const originalGrantedAt = first.grantedAt;

			// Small delay not needed since we just need to check the value is preserved
			const second = saveBrowserNotificationDeviceRecord("granted");
			expect(second.grantedAt).toBe(originalGrantedAt);
		});

		it("preserves previous deniedAt when transitioning from denied to default", () => {
			const denied = saveBrowserNotificationDeviceRecord("denied");
			const deniedAt = denied.deniedAt;

			const def = saveBrowserNotificationDeviceRecord("default");
			expect(def.deniedAt).toBe(deniedAt);
		});

		it("clears grantedAt when transitioning from granted to denied", () => {
			saveBrowserNotificationDeviceRecord("granted");
			const denied = saveBrowserNotificationDeviceRecord("denied");
			expect(denied.grantedAt).toBeUndefined();
			expect(denied.deniedAt).toBeDefined();
		});

		it("handles localStorage.setItem throwing gracefully", () => {
			vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
				throw new Error("QuotaExceeded");
			});
			// Should not throw, returns the record anyway
			const result = saveBrowserNotificationDeviceRecord("granted");
			expect(result.permission).toBe("granted");
		});

		it("saves 'unsupported' permission correctly", () => {
			const result = saveBrowserNotificationDeviceRecord("unsupported");
			expect(result.permission).toBe("unsupported");
			expect(result.grantedAt).toBeUndefined();
		});
	});

	// ─── hasGrantedBrowserNotificationDeviceRecord ──────────────────────

	describe("hasGrantedBrowserNotificationDeviceRecord", () => {
		it("returns false when no record exists", () => {
			expect(hasGrantedBrowserNotificationDeviceRecord()).toBe(false);
		});

		it("returns true when record has permission 'granted'", () => {
			saveBrowserNotificationDeviceRecord("granted");
			expect(hasGrantedBrowserNotificationDeviceRecord()).toBe(true);
		});

		it("returns false when record has permission 'denied'", () => {
			saveBrowserNotificationDeviceRecord("denied");
			expect(hasGrantedBrowserNotificationDeviceRecord()).toBe(false);
		});

		it("returns false when record has permission 'default'", () => {
			saveBrowserNotificationDeviceRecord("default");
			expect(hasGrantedBrowserNotificationDeviceRecord()).toBe(false);
		});
	});

	// ─── getBrowserMessageNotificationPermission ────────────────────────

	describe("getBrowserMessageNotificationPermission", () => {
		it("returns 'unsupported' when Notification is not in window", () => {
			removeBrowserNotification();
			expect(getBrowserMessageNotificationPermission()).toBe("unsupported");
		});

		it("returns 'granted' when Notification.permission is granted", () => {
			installBrowserNotificationMock("granted");
			expect(getBrowserMessageNotificationPermission()).toBe("granted");
		});

		it("returns 'denied' when Notification.permission is denied", () => {
			installBrowserNotificationMock("denied");
			expect(getBrowserMessageNotificationPermission()).toBe("denied");
		});

		it("returns 'default' when Notification.permission is default", () => {
			installBrowserNotificationMock("default");
			expect(getBrowserMessageNotificationPermission()).toBe("default");
		});
	});

	// ─── requestBrowserMessageNotificationPermission ────────────────────

	describe("requestBrowserMessageNotificationPermission", () => {
		it("returns 'unsupported' when Notification is not available", async () => {
			removeBrowserNotification();
			const result = await requestBrowserMessageNotificationPermission();
			expect(result).toBe("unsupported");
		});

		it("calls requestPermission and saves record when permission is 'default'", async () => {
			installBrowserNotificationMock("default");
			// requestPermission returns "granted" by default in our mock (returns the static permission)
			// but the static permission is "default", so requestPermission returns "default"
			// Let's override requestPermission to return "granted"
			(
				window.Notification.requestPermission as ReturnType<typeof vi.fn>
			).mockResolvedValue("granted");

			const result = await requestBrowserMessageNotificationPermission();
			expect(result).toBe("granted");
			expect(window.Notification.requestPermission).toHaveBeenCalled();

			// Should have saved to localStorage
			const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
			expect(stored.permission).toBe("granted");
		});

		it("does not call requestPermission when already 'granted'", async () => {
			installBrowserNotificationMock("granted");
			const result = await requestBrowserMessageNotificationPermission();
			expect(result).toBe("granted");
			expect(window.Notification.requestPermission).not.toHaveBeenCalled();

			// Should still save the record
			const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
			expect(stored.permission).toBe("granted");
		});

		it("does not call requestPermission when already 'denied'", async () => {
			installBrowserNotificationMock("denied");
			const result = await requestBrowserMessageNotificationPermission();
			expect(result).toBe("denied");
			expect(window.Notification.requestPermission).not.toHaveBeenCalled();
		});
	});

	// ─── showBrowserMessageNotification ─────────────────────────────────

	describe("showBrowserMessageNotification", () => {
		it("returns false when Notification is not in window", () => {
			removeBrowserNotification();
			expect(showBrowserMessageNotification(sampleNotification)).toBe(false);
		});

		it("returns false when permission is not 'granted'", () => {
			installBrowserNotificationMock("denied");
			expect(showBrowserMessageNotification(sampleNotification)).toBe(false);
		});

		it("returns false when permission is 'granted' but no device record exists", () => {
			installBrowserNotificationMock("granted");
			// No saveBrowserNotificationDeviceRecord call
			expect(showBrowserMessageNotification(sampleNotification)).toBe(false);
		});

		it("returns false when device record exists but permission is not 'granted'", () => {
			installBrowserNotificationMock("default");
			saveBrowserNotificationDeviceRecord("granted");
			expect(showBrowserMessageNotification(sampleNotification)).toBe(false);
		});

		it("creates a Notification and returns true when permission is 'granted' and device record is granted", () => {
			installBrowserNotificationMock("granted");
			saveBrowserNotificationDeviceRecord("granted");

			const result = showBrowserMessageNotification(sampleNotification);
			expect(result).toBe(true);
			expect(browserNotificationMock).toHaveBeenCalledWith("Alice", {
				body: "Hey there!",
				icon: "/switchbord_icon_transparent.png",
				badge: "/switchbord_icon_transparent.png",
				tag: "switchbord-message-conv-1",
			});
		});

		it("returns false when the Notification constructor throws", () => {
			installBrowserNotificationMock("granted");
			saveBrowserNotificationDeviceRecord("granted");
			browserNotificationMock.mockImplementation(() => {
				throw new Error("Notification error");
			});

			expect(showBrowserMessageNotification(sampleNotification)).toBe(false);
		});

		it("uses conversationId in the tag for deduplication", () => {
			installBrowserNotificationMock("granted");
			saveBrowserNotificationDeviceRecord("granted");

			const notification: MsnPopupNotification = {
				id: "msg-2",
				conversationId: "conv-42",
				title: "Bob",
				body: "Test body",
				href: "/inbox?conversation=conv-42",
			};
			showBrowserMessageNotification(notification);

			expect(browserNotificationMock).toHaveBeenCalledWith(
				"Bob",
				expect.objectContaining({
					tag: "switchbord-message-conv-42",
				}),
			);
		});
	});
});
