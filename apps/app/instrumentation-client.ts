import { initializeAnalytics } from "@repo/analytics/instrumentation-client";
import { initializeSentry } from "@repo/observability/client";
import { startPostHog } from "@/lib/posthog";

// PERF (BORD-FCP): Next.js loads instrumentation-client.ts BEFORE hydration on
// first load. Running analytics/observability init synchronously here put their
// main-thread setup work (SDK init, DOM-walking integrations) directly in the
// pre-first-paint window and starved FCP (observed prod FCP≈LCP≈30s with a
// ~40ms TTFB). Defer both inits until the browser is idle so first paint +
// hydration win the main thread; analytics losing the first ~1s of a session
// is an acceptable trade for a usable inbox. Error monitoring still initializes
// within the idle callback (well before any real user interaction), and
// unhandled errors during the tiny pre-init window are still surfaced by the
// browser + captured once Sentry is up.
const deferToIdle = (fn: () => void): void => {
	if (typeof window === "undefined") return;
	const ric = (
		window as unknown as {
			requestIdleCallback?: (
				cb: () => void,
				opts?: { timeout: number },
			) => void;
		}
	).requestIdleCallback;
	if (typeof ric === "function") {
		ric(fn, { timeout: 3000 });
	} else {
		window.setTimeout(fn, 0);
	}
};

deferToIdle(() => {
	// Wrap so a failure in one initializer never blocks the other.
	try {
		initializeSentry();
	} catch {
		// no-op: observability init must never break the app
	}
	// posthog-js is loaded here, on demand. PostHog calls made before it is
	// ready are queued by @/lib/posthog and replayed after init; a failed load
	// is swallowed there (analytics init must never break the app).
	void startPostHog(initializeAnalytics);
});

export { onRouterTransitionStart } from "@repo/observability/client";
