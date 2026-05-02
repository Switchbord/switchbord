"use client";

import { useCallback, useEffect } from "react";

const VERSION_ENDPOINT = "/api/version";
const REFRESHED_VERSION_KEY = "switchbord:last-hard-refresh-version";
const CHECK_INTERVAL_MS = 5 * 60 * 1000;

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

const readLastRefreshVersion = () => {
	try {
		return window.sessionStorage.getItem(REFRESHED_VERSION_KEY);
	} catch {
		return null;
	}
};

const writeLastRefreshVersion = (version: string) => {
	try {
		window.sessionStorage.setItem(REFRESHED_VERSION_KEY, version);
	} catch {
		// Ignore storage failures; a single reload is still safe.
	}
};

export const VersionRefreshBoundary = ({
	currentVersion,
}: {
	readonly currentVersion: string;
}) => {
	const checkVersion = useCallback(async () => {
		if (document.visibilityState === "hidden") return;
		if (isEditableElement(document.activeElement)) return;

		try {
			const response = await fetch(VERSION_ENDPOINT, { cache: "no-store" });
			if (!response.ok) return;
			const payload = (await response.json()) as VersionPayload;
			const latestVersion = payload.version?.trim();
			if (!shouldHardRefreshForVersion(currentVersion, latestVersion)) return;
			if (!latestVersion || readLastRefreshVersion() === latestVersion) return;

			writeLastRefreshVersion(latestVersion);
			window.location.reload();
		} catch {
			// Network/version-check failures should never interrupt the app.
		}
	}, [currentVersion]);

	useEffect(() => {
		void checkVersion();
		const handleFocus = () => void checkVersion();
		const handleVisibilityChange = () => {
			if (document.visibilityState === "visible") {
				void checkVersion();
			}
		};
		const interval = window.setInterval(
			() => void checkVersion(),
			CHECK_INTERVAL_MS,
		);

		window.addEventListener("focus", handleFocus);
		document.addEventListener("visibilitychange", handleVisibilityChange);
		return () => {
			window.clearInterval(interval);
			window.removeEventListener("focus", handleFocus);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
		};
	}, [checkVersion]);

	return null;
};
