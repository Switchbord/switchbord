import posthog from "posthog-js";

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST;

let initialized = false;

export const initPostHog = (): void => {
	if (!POSTHOG_KEY || typeof window === "undefined") {
		return;
	}

	if (initialized) {
		return;
	}

	posthog.init(POSTHOG_KEY, {
		api_host: POSTHOG_HOST || "https://us.i.posthog.com",
		loaded: (_ph) => {
			if (process.env.NODE_ENV === "development") {
				// eslint-disable-next-line no-console
				console.log("[PostHog] Initialized");
			}
		},
		// Opt-out of autocapture if you want to be explicit
		autocapture: true,
		capture_pageview: true,
		capture_pageleave: true,
		persistence: "localStorage+cookie",
	});

	initialized = true;
};

/**
 * Set workspace_id as a super property so it's included in all subsequent events.
 */
export const setPostHogWorkspaceId = (workspaceId: string | null): void => {
	if (!initialized || !POSTHOG_KEY) {
		return;
	}

	if (workspaceId) {
		posthog.register({ workspace_id: workspaceId });
	} else {
		posthog.unregister("workspace_id");
	}
};

/**
 * Identify a user in PostHog.
 */
export const identifyPostHogUser = (
	userId: string,
	properties?: Record<string, unknown>,
): void => {
	if (!initialized || !POSTHOG_KEY) {
		return;
	}

	posthog.identify(userId, properties);
};

/**
 * Reset PostHog identity (e.g., on logout).
 */
export const resetPostHogUser = (): void => {
	if (!initialized || !POSTHOG_KEY) {
		return;
	}

	posthog.reset();
};

/**
 * Capture a custom event in PostHog.
 */
export const capturePostHogEvent = (
	event: string,
	properties?: Record<string, unknown>,
): void => {
	if (!initialized || !POSTHOG_KEY) {
		return;
	}

	posthog.capture(event, properties);
};

export { posthog };
