import { afterEach, describe, expect, it, vi } from "vitest";
import {
	loadNotificationPrefs,
	saveNotificationPrefs,
} from "./notification-prefs";

describe("notification preferences", () => {
	afterEach(() => {
		localStorage.clear();
		vi.restoreAllMocks();
	});

	it("defaults new browsers to the ding notification sound", () => {
		expect(loadNotificationPrefs()).toMatchObject({
			soundEnabled: true,
			soundVariant: "ding",
			visualEnabled: true,
			popupEnabled: true,
		});
	});

	it("keeps user-selected local notification options instead of forcing defaults", () => {
		saveNotificationPrefs({
			soundEnabled: true,
			soundVariant: "soft",
			visualEnabled: true,
			popupEnabled: false,
		});

		expect(loadNotificationPrefs()).toMatchObject({
			soundVariant: "soft",
			popupEnabled: false,
		});
	});

	it("falls back to ding when stored preferences omit or corrupt the sound", () => {
		localStorage.setItem(
			"switchbord.notifications",
			JSON.stringify({ soundEnabled: true, soundVariant: "boop" }),
		);

		expect(loadNotificationPrefs().soundVariant).toBe("ding");
	});
});
