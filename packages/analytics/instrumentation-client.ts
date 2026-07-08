import posthog from "posthog-js";
import { keys } from "./keys";

export const initializeAnalytics = () => {
	const { NEXT_PUBLIC_POSTHOG_KEY, NEXT_PUBLIC_POSTHOG_HOST } = keys();

	if (!(NEXT_PUBLIC_POSTHOG_KEY && NEXT_PUBLIC_POSTHOG_HOST)) {
		return;
	}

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
