import { PostHog } from "posthog-node";

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST;

let client: PostHog | null = null;

/**
 * Get or create the server-side PostHog client.
 * Returns null if PostHog is not configured.
 */
export const getPostHogServer = (): PostHog | null => {
	if (!POSTHOG_KEY) {
		return null;
	}

	if (!client) {
		client = new PostHog(POSTHOG_KEY, {
			host: POSTHOG_HOST || "https://eu.i.posthog.com",
			// Flush events after 3 seconds or when 20 events are queued
			flushAt: 20,
			flushInterval: 3000,
		});
	}

	return client;
};

/**
 * Capture a server-side event in PostHog.
 * No-op if PostHog is not configured.
 */
export const captureServerEvent = (
	distinctId: string,
	event: string,
	properties?: Record<string, unknown>,
): void => {
	const ph = getPostHogServer();
	if (!ph) {
		return;
	}

	ph.capture({
		distinctId,
		event,
		properties,
	});
};

/**
 * Set workspace_id as a super property for server-side events.
 */
export const captureServerEventWithWorkspace = (
	distinctId: string,
	event: string,
	workspaceId: string,
	properties?: Record<string, unknown>,
): void => {
	captureServerEvent(distinctId, event, {
		...properties,
		workspace_id: workspaceId,
	});
};

/**
 * Identify a user on the server side.
 */
export const identifyServerUser = (
	distinctId: string,
	properties?: Record<string, unknown>,
): void => {
	const ph = getPostHogServer();
	if (!ph) {
		return;
	}

	ph.identify({
		distinctId,
		properties,
	});
};

/**
 * Gracefully shut down the PostHog client (call at process exit).
 */
export const shutdownPostHogServer = async (): Promise<void> => {
	if (client) {
		await client.shutdown();
		client = null;
	}
};
