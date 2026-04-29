/**
 * Operator notification preferences stored in localStorage.
 *
 * These are per-device/browser preferences (not synced across sessions).
 * A future migration can persist them to Supabase (operator_preferences table).
 */

import type { SoundVariant } from "./notification-sounds";

const STORAGE_KEY = "switchbord.notifications";

export interface NotificationPrefs {
	soundEnabled: boolean;
	soundVariant: SoundVariant;
	visualEnabled: boolean;
}

const DEFAULTS: NotificationPrefs = {
	soundEnabled: true,
	soundVariant: "ding",
	visualEnabled: true,
};

export function loadNotificationPrefs(): NotificationPrefs {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return DEFAULTS;
		const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
		return {
			soundEnabled:
				typeof parsed.soundEnabled === "boolean"
					? parsed.soundEnabled
					: DEFAULTS.soundEnabled,
			soundVariant: (["pop", "ding", "soft"] as SoundVariant[]).includes(
				parsed.soundVariant as SoundVariant,
			)
				? (parsed.soundVariant as SoundVariant)
				: DEFAULTS.soundVariant,
			visualEnabled:
				typeof parsed.visualEnabled === "boolean"
					? parsed.visualEnabled
					: DEFAULTS.visualEnabled,
		};
	} catch {
		return DEFAULTS;
	}
}

export function saveNotificationPrefs(prefs: NotificationPrefs) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
	} catch {
		// localStorage may be unavailable (private mode); ignore.
	}
}
