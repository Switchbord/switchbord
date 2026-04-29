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
		});
	});

	it("keeps a user-selected sound instead of forcing the default", () => {
		saveNotificationPrefs({
			soundEnabled: true,
			soundVariant: "soft",
			visualEnabled: true,
		});

		expect(loadNotificationPrefs().soundVariant).toBe("soft");
	});

	it("falls back to ding when stored preferences omit or corrupt the sound", () => {
		localStorage.setItem(
			"switchbord.notifications",
			JSON.stringify({ soundEnabled: true, soundVariant: "boop" }),
		);

		expect(loadNotificationPrefs().soundVariant).toBe("ding");
	});
});
