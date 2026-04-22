import posthog from "posthog-js";

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST;

/**
 * Initialize PostHog on the client.
 *
 * Called from both `instrumentation-client.ts` (Next.js 15.3+ lifecycle,
 * fires on every route transition) and `PostHogProvider` (mount fallback).
 * PostHog's init is idempotent — calling it twice is safe.
 */
export const initPostHog = (): void => {
	if (!POSTHOG_KEY || typeof window === "undefined") {
		return;
	}

	posthog.init(POSTHOG_KEY, {
		api_host: POSTHOG_HOST || "https://eu.i.posthog.com",
		// Auto-configure recommended settings for new projects (PostHog 2026-01-30 defaults)
		defaults: "2026-01-30",
	});
};

/**
 * Set workspace_id as a super property so it's included in all subsequent events.
 */
export const setPostHogWorkspaceId = (workspaceId: string | null): void => {
	if (!POSTHOG_KEY || typeof window === "undefined") {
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
	if (!POSTHOG_KEY || typeof window === "undefined") {
		return;
	}

	posthog.identify(userId, properties);
};

/**
 * Reset PostHog identity (e.g., on logout).
 */
export const resetPostHogUser = (): void => {
	if (!POSTHOG_KEY || typeof window === "undefined") {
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
	if (!POSTHOG_KEY || typeof window === "undefined") {
		return;
	}

	posthog.capture(event, properties);
};

export { posthog };
