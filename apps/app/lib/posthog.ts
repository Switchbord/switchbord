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
		// BORD-FCP: session recording (rrweb) and autocapture were deliberately
		// disabled for performance — recording starts via async remote config
		// AFTER init, so an accidental call to this function would otherwise
		// silently re-enable it mid-session. Recording must only ever be
		// re-enabled deliberately and lazily (see instrumentation-client.ts).
		disable_session_recording: true,
		autocapture: false,
	});

	// PostHog <-> Sentry bridge. Registering these super-props attaches the
	// PostHog session URL to every Sentry error event, so Sentry issues show a
	// "View in PostHog" / session-replay link, and PostHog records a
	// `$sentry_exception` event for sessions that hit a Sentry error. Requires
	// the Sentry integration to also be enabled in the PostHog dashboard.
	//
	// Org slug is constant for this project; the numeric project id is parsed
	// from the DSN path (https://<key>@<host>/<projectId>) so we don't depend on
	// a separate NEXT_PUBLIC env var that would have to be kept in sync.
	const sentryDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
	if (sentryDsn) {
		const projectId = sentryDsn.split("/").pop();
		posthog.register({
			$sentry_dsn: sentryDsn,
			$sentry_organization: "switchbord",
			...(projectId && /^\d+$/.test(projectId)
				? { $sentry_project_id: projectId }
				: {}),
		});
	}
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
 * Sends both `email` (custom) and `$email` (PostHog standard) so the person
 * shows up correctly in People search and email-based integrations.
 */
export const identifyPostHogUser = (
	userId: string,
	properties?: Record<string, unknown>,
): void => {
	if (!POSTHOG_KEY || typeof window === "undefined") {
		return;
	}

	// If email is provided, ensure it's also sent as the PostHog standard $email
	// property so cohorts, HubSpot sync, and People search all work correctly.
	const enrichedProperties = properties?.email
		? { ...properties, $email: properties.email }
		: properties;

	posthog.identify(userId, enrichedProperties);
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
