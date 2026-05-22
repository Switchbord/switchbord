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
	popupEnabled: boolean;
}

// Exported so callers can use it as the SSR-safe initial useState value before
// the localStorage read fires in useEffect (avoids hydration mismatch on /inbox).
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
	soundEnabled: true,
	soundVariant: "ding",
	visualEnabled: true,
	popupEnabled: true,
};

/** @deprecated Use DEFAULT_NOTIFICATION_PREFS directly */
const DEFAULTS = DEFAULT_NOTIFICATION_PREFS;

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
			popupEnabled:
				typeof parsed.popupEnabled === "boolean"
					? parsed.popupEnabled
					: DEFAULTS.popupEnabled,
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

export function syncNotificationPrefsFromUserSettings(preferences: {
	readonly notifications?: {
		readonly popupEnabled?: boolean;
		readonly soundEnabled?: boolean;
		readonly soundVariant?: string;
		readonly visualEnabled?: boolean;
	};
}): NotificationPrefs {
	const current = loadNotificationPrefs();
	const validVariants: SoundVariant[] = ["pop", "ding", "soft"];
	const serverVariant = preferences.notifications?.soundVariant;
	const next: NotificationPrefs = {
		...current,
		popupEnabled: preferences.notifications?.popupEnabled !== false,
		soundEnabled: preferences.notifications?.soundEnabled !== false,
		soundVariant: validVariants.includes(serverVariant as SoundVariant)
			? (serverVariant as SoundVariant)
			: current.soundVariant,
		visualEnabled: preferences.notifications?.visualEnabled !== false,
	};
	saveNotificationPrefs(next);
	return next;
}
