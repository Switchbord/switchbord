import * as Sentry from "@sentry/nextjs";

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

export const initializeSentry = (): void => {
	if (!SENTRY_DSN) {
		return;
	}

	Sentry.init({
		dsn: SENTRY_DSN,
		environment:
			process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
		tracesSampleRate:
			(process.env.VERCEL_ENV ?? process.env.NODE_ENV) === "production"
				? 0.1
				: 1.0,
		enableLogs: true,
		// PERF (BORD-FCP): replayIntegration() installs an rrweb DOM recorder AT
		// INIT (it must buffer continuously so an on-error replay has history),
		// even with replaysSessionSampleRate=0. Two rrweb recorders (this +
		// PostHog) initializing synchronously before first paint on the large
		// /inbox DOM starved FCP (observed prod FCP≈LCP≈30s with 40ms TTFB).
		// Error + console monitoring is kept; on-error session replay is dropped
		// from the boot path. If replay is wanted back, lazy-load it via
		// Sentry.lazyLoadIntegration from requestIdleCallback, never at init.
		integrations: [
			// Forward console.warn and console.error to Sentry Logs.
			// Using ["warn", "error"] only — "log" is too noisy (next-intl, react-query).
			Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
		],
		debug: false,
	});
};

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
