import type { PostHog } from "posthog-js";

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;

/*
 * PERF: posthog-js (~181 KB raw) is not imported statically. Its init already
 * waits for an idle slot (instrumentation-client.ts), so the SDK is now loaded
 * there too, with a dynamic import, and stays out of every route's first-load
 * JS. Until it is loaded and initialized, the calls below are queued, then
 * replayed in order. posthog-js itself drops calls made before `init`, so
 * identify/register calls that ran before the idle init used to be lost.
 */
type PostHogCall = (client: PostHog) => void;

// Bounds memory if PostHog never loads (blocked, offline, slow idle slot).
// The earliest calls are kept: identify and the super-properties come first.
export const MAX_QUEUED_POSTHOG_CALLS = 200;

let client: PostHog | null = null;
let loading: Promise<PostHog | null> | null = null;
// Set when loading finished without a client (not configured, or failed).
let unavailable = false;
const queue: PostHogCall[] = [];

const run = (call: PostHogCall): void => {
	if (!POSTHOG_KEY || typeof window === "undefined" || unavailable) {
		return;
	}
	if (client) {
		call(client);
		return;
	}
	if (queue.length < MAX_QUEUED_POSTHOG_CALLS) {
		queue.push(call);
	}
};

/**
 * Load and initialize posthog-js once, then replay the queued calls.
 *
 * `init` does the dynamic `import("posthog-js")` and `posthog.init(...)` and
 * returns the client, or null when PostHog is not configured (see
 * `initializeAnalytics` in @repo/analytics). A failed load is swallowed:
 * analytics must never break the app. Later calls return the same promise.
 */
export const startPostHog = (
	init: () => Promise<PostHog | null>,
): Promise<PostHog | null> => {
	if (!loading) {
		loading = init()
			.catch(() => null)
			.then((loaded) => {
				client = loaded;
				unavailable = !loaded;
				const pending = queue.splice(0);
				if (loaded) {
					for (const call of pending) {
						try {
							call(loaded);
						} catch {
							// One failed replay must not drop the others.
						}
					}
				}
				return loaded;
			});
	}
	return loading;
};

/**
 * The posthog-js calls the app makes, queued until the SDK has loaded. Use this
 * instead of importing posthog-js, which would put it back in first-load JS.
 */
export const posthog = {
	capture: (...args: Parameters<PostHog["capture"]>): void =>
		run((ph) => {
			ph.capture(...args);
		}),
	identify: (...args: Parameters<PostHog["identify"]>): void =>
		run((ph) => ph.identify(...args)),
	register: (...args: Parameters<PostHog["register"]>): void =>
		run((ph) => ph.register(...args)),
	unregister: (...args: Parameters<PostHog["unregister"]>): void =>
		run((ph) => ph.unregister(...args)),
	reset: (...args: Parameters<PostHog["reset"]>): void =>
		run((ph) => ph.reset(...args)),
};

/**
 * Set workspace_id as a super property so it's included in all subsequent events.
 */
export const setPostHogWorkspaceId = (workspaceId: string | null): void => {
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
	posthog.reset();
};

/**
 * Capture a custom event in PostHog.
 */
export const capturePostHogEvent = (
	event: string,
	properties?: Record<string, unknown>,
): void => {
	posthog.capture(event, properties);
};
