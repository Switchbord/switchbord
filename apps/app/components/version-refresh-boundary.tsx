"use client";

import { createBrowserSupabaseClient } from "@repo/auth/client";
import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";

const VERSION_ENDPOINT = "/api/version";
const DISMISSED_VERSION_KEY = "switchbord:dismissed-update-version";

// Polling cadence — realtime push is the primary signal; this is the fallback
// for tabs that miss a broadcast (e.g. backgrounded through a disconnect).
const POLL_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

// After the user clicks "Later" on the toast, re-prompt with a persistent
// banner this many ms after the dismissal.
const LATER_REMINDER_DELAY_MS = 30 * 60 * 1000; // 30 minutes

// If no mouse/keyboard activity for this long after detecting an update,
// auto-reload — even if the user never interacted with the toast. Prevents
// a pinned-but-idle tab from running an outdated bundle forever.
const IDLE_AUTO_REFRESH_MS = 10 * 60 * 1000; // 10 minutes

const TOAST_ID = "switchbord-update-available";
const BANNER_ID = "switchbord-update-reminder";

interface VersionPayload {
	readonly version?: string | null;
}

export const shouldHardRefreshForVersion = (
	currentVersion: string,
	latestVersion: string | null | undefined,
) => {
	const current = currentVersion.trim();
	const latest = latestVersion?.trim();
	return Boolean(current && latest && current !== latest);
};

export const isEditableElement = (element: Element | null) => {
	if (!element) return false;
	if (
		element instanceof HTMLElement &&
		(element.isContentEditable ||
			element.getAttribute("contenteditable") === "true")
	) {
		return true;
	}
	return ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName);
};

const readDismissedVersion = () => {
	try {
		return window.sessionStorage.getItem(DISMISSED_VERSION_KEY);
	} catch {
		return null;
	}
};

const writeDismissedVersion = (version: string) => {
	try {
		window.sessionStorage.setItem(DISMISSED_VERSION_KEY, version);
	} catch {
		// Ignore storage failures; at worst we'll re-toast on the next poll.
	}
};

const clearDismissedVersion = () => {
	try {
		window.sessionStorage.removeItem(DISMISSED_VERSION_KEY);
	} catch {
		// ignore
	}
};

const performReload = () => {
	window.location.reload();
};

interface UseUpdateNotifierArgs {
	readonly currentVersion: string;
	readonly onReload?: () => void;
}

/**
 * Central state machine: receives candidate "latest" versions from both the
 * realtime channel and the poll fallback, and decides whether to raise a
 * toast, schedule the 30-minute banner, or trigger an idle-timeout reload.
 *
 * Exposed for tests.
 */
export const createUpdateNotifier = ({
	currentVersion,
	onReload = performReload,
}: UseUpdateNotifierArgs) => {
	let pendingVersion: string | null = null;
	let toastShownForVersion: string | null = null;
	let bannerTimer: ReturnType<typeof setTimeout> | null = null;
	let idleTimer: ReturnType<typeof setTimeout> | null = null;

	const clearBannerTimer = () => {
		if (bannerTimer) {
			clearTimeout(bannerTimer);
			bannerTimer = null;
		}
	};

	const clearIdleTimer = () => {
		if (idleTimer) {
			clearTimeout(idleTimer);
			idleTimer = null;
		}
	};

	const resetIdleTimer = () => {
		clearIdleTimer();
		if (!pendingVersion) return;
		idleTimer = setTimeout(() => {
			// Fresh no-activity window after an update was pending — safe to
			// reload without user input.
			if (pendingVersion && !isEditableElement(document.activeElement)) {
				onReload();
			}
		}, IDLE_AUTO_REFRESH_MS);
	};

	const showBanner = () => {
		// Persistent: duration: Infinity. Dismissible only via the Refresh
		// button so stragglers can't silently ignore it forever.
		toast("A new version of Switchbord has been available for 30 minutes.", {
			id: BANNER_ID,
			description: "Refresh now to pick up the latest changes.",
			duration: Number.POSITIVE_INFINITY,
			action: {
				label: "Refresh",
				onClick: () => {
					clearDismissedVersion();
					onReload();
				},
			},
		});
		// Idle fallback stays armed — banner doesn't replace it.
	};

	const scheduleLaterBanner = (version: string) => {
		clearBannerTimer();
		bannerTimer = setTimeout(() => {
			if (pendingVersion === version) {
				showBanner();
			}
		}, LATER_REMINDER_DELAY_MS);
	};

	const showToast = (version: string) => {
		toastShownForVersion = version;
		toast("A new version of Switchbord is available", {
			id: TOAST_ID,
			description: "Refresh to pick up the latest changes.",
			duration: Number.POSITIVE_INFINITY,
			action: {
				label: "Refresh now",
				onClick: () => {
					clearDismissedVersion();
					clearBannerTimer();
					clearIdleTimer();
					onReload();
				},
			},
			cancel: {
				label: "Later",
				onClick: () => {
					writeDismissedVersion(version);
					scheduleLaterBanner(version);
				},
			},
		});
	};

	const notifyLatestVersion = (latestVersion: string | null | undefined) => {
		if (!shouldHardRefreshForVersion(currentVersion, latestVersion)) return;
		const version = (latestVersion ?? "").trim();
		if (!version) return;
		// Already showing the toast for this exact version — don't stack.
		if (toastShownForVersion === version) return;
		// User previously dismissed this version with "Later" — the 30-min
		// timer will take it from here; don't re-toast on every poll.
		if (readDismissedVersion() === version) {
			if (!bannerTimer) scheduleLaterBanner(version);
			pendingVersion = version;
			resetIdleTimer();
			return;
		}
		pendingVersion = version;
		showToast(version);
		resetIdleTimer();
	};

	return {
		notifyLatestVersion,
		onUserActivity: () => {
			if (pendingVersion) resetIdleTimer();
		},
		cleanup: () => {
			clearBannerTimer();
			clearIdleTimer();
		},
		// Test helpers
		_getState: () => ({
			pendingVersion,
			toastShownForVersion,
			hasBannerTimer: bannerTimer !== null,
			hasIdleTimer: idleTimer !== null,
		}),
	};
};

export type UpdateNotifier = ReturnType<typeof createUpdateNotifier>;

export const VersionRefreshBoundary = ({
	currentVersion,
}: {
	readonly currentVersion: string;
}) => {
	const notifierRef = useRef<UpdateNotifier | null>(null);
	// Keep one notifier instance for the whole component lifetime. Re-creating
	// on every render would blow away in-flight banner/idle timers.
	if (!notifierRef.current) {
		notifierRef.current = createUpdateNotifier({ currentVersion });
	}

	const poll = useCallback(async () => {
		if (document.visibilityState === "hidden") return;
		try {
			const response = await fetch(VERSION_ENDPOINT, { cache: "no-store" });
			if (!response.ok) return;
			const payload = (await response.json()) as VersionPayload;
			notifierRef.current?.notifyLatestVersion(payload.version);
		} catch {
			// Network/version-check failures should never interrupt the app.
		}
	}, []);

	useEffect(() => {
		void poll();
		const interval = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
		const handleFocus = () => void poll();
		const handleVisibilityChange = () => {
			if (document.visibilityState === "visible") void poll();
		};
		const handleActivity = () => notifierRef.current?.onUserActivity();

		window.addEventListener("focus", handleFocus);
		document.addEventListener("visibilitychange", handleVisibilityChange);
		window.addEventListener("mousemove", handleActivity, { passive: true });
		window.addEventListener("keydown", handleActivity, { passive: true });
		window.addEventListener("touchstart", handleActivity, { passive: true });

		return () => {
			window.clearInterval(interval);
			window.removeEventListener("focus", handleFocus);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
			window.removeEventListener("mousemove", handleActivity);
			window.removeEventListener("keydown", handleActivity);
			window.removeEventListener("touchstart", handleActivity);
			notifierRef.current?.cleanup();
		};
	}, [poll]);

	useEffect(() => {
		// Realtime push: every authenticated session subscribes to INSERTs on
		// public.app_releases. Server upserts a new row on first /api/version
		// after a deploy, which fans out to every client within ~1–2s.
		const supabase = createBrowserSupabaseClient();
		const channel = supabase
			.channel("app:releases")
			.on(
				"postgres_changes",
				{ event: "INSERT", schema: "public", table: "app_releases" },
				(payload: { new?: { version?: string | null } }) => {
					notifierRef.current?.notifyLatestVersion(payload.new?.version);
				},
			)
			.subscribe();
		return () => {
			void supabase.removeChannel(channel);
		};
	}, []);

	return null;
};
