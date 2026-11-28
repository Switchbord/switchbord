import type { PostHog } from "posthog-js";

const isUrl = (value: string): boolean => {
	try {
		return Boolean(new URL(value));
	} catch {
		return false;
	}
};

/*
 * Browser-only, so no keys(): createEnv + zod here shipped all of zod
 * (~264 KB raw) to every route. Next.js inlines these NEXT_PUBLIC_* values at
 * build time, and keys() still validates them on the server (./provider.tsx in
 * the root layout, ./server.ts). The checks are keys()'s, with a clear error.
 */
export const readPostHogConfig = (): { key: string; host: string } | null => {
	const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
	const host = process.env.NEXT_PUBLIC_POSTHOG_HOST;
	if (!(key && host)) {
		return null;
	}
	if (!key.startsWith("phc_")) {
		throw new Error(
			'[analytics] NEXT_PUBLIC_POSTHOG_KEY must start with "phc_".',
		);
	}
	if (!isUrl(host)) {
		throw new Error("[analytics] NEXT_PUBLIC_POSTHOG_HOST must be a URL.");
	}
	return { key, host };
};

/**
 * Load posthog-js and initialize it. Returns the client, or null when PostHog
 * is not configured.
 *
 * PERF: posthog-js (~181 KB raw) is imported here, on demand, instead of
 * statically: the caller runs this in an idle callback, so a static import only
 * put the SDK in every route's first-load JS without starting it any sooner.
 */
export const initializeAnalytics = async (): Promise<PostHog | null> => {
	const config = readPostHogConfig();
	if (!config) {
		return null;
	}
	const { key: NEXT_PUBLIC_POSTHOG_KEY, host: NEXT_PUBLIC_POSTHOG_HOST } =
		config;

	// Named export: the default import differs between bundler and Node typings.
	const { posthog } = await import("posthog-js");
	posthog.init(NEXT_PUBLIC_POSTHOG_KEY, {
		api_host: NEXT_PUBLIC_POSTHOG_HOST,
		// Recommended defaults for new projects (auto-configures best-practice settings)
		defaults: "2026-01-30",
		// PERF (BORD-FCP): the `2026-01-30` defaults preset turns on session
		// recording (rrweb). rrweb's initial full-DOM snapshot + mutation observer
		// on the large /inbox DOM is a multi-second-to-tens-of-seconds main-thread
		// hog that ran at boot and starved first paint (observed prod FCP≈LCP≈30s
		// with 40ms TTFB). Session replay was never intentionally tuned, so turn it
		// off by default. Re-enable deliberately (and lazily, from requestIdleCallback)
		// if replay is ever needed — never let it block first paint.
		disable_session_recording: true,
		// Autocapture also walks the DOM on init; keep event capture but drop the
		// heavy autocapture DOM scan from the boot path.
		autocapture: false,
	});
	registerSentryBridge(posthog);
	return posthog;
};

/*
 * PostHog <-> Sentry bridge. Registering these super-props attaches the
 * PostHog session URL to every Sentry error event, so Sentry issues show a
 * "View in PostHog" / session-replay link, and PostHog records a
 * `$sentry_exception` event for sessions that hit a Sentry error. Requires
 * the Sentry integration to also be enabled in the PostHog dashboard.
 *
 * Org slug is constant for this project; the numeric project id is parsed
 * from the DSN path (https://<key>@<host>/<projectId>) so we don't depend on
 * a separate NEXT_PUBLIC env var that would have to be kept in sync.
 *
 * Moved here from apps/app `initPostHog`, which nothing called, so these
 * properties were never registered.
 */
const registerSentryBridge = (posthog: PostHog): void => {
	const sentryDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
	if (!sentryDsn) {
		return;
	}
	const projectId = sentryDsn.split("/").pop();
	posthog.register({
		$sentry_dsn: sentryDsn,
		$sentry_organization: "switchbord",
		...(projectId && /^\d+$/.test(projectId)
			? { $sentry_project_id: projectId }
			: {}),
	});
};
