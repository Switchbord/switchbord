import posthog from "posthog-js";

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

export const initializeAnalytics = () => {
	const config = readPostHogConfig();
	if (!config) {
		return;
	}
	const { key: NEXT_PUBLIC_POSTHOG_KEY, host: NEXT_PUBLIC_POSTHOG_HOST } =
		config;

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
};
