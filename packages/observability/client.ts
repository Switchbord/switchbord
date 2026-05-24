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
		// Capture a full session replay any time an error occurs.
		// Session sampling is off (0) — we only record on errors.
		integrations: [
			Sentry.replayIntegration(),
			// Forward console.warn and console.error to Sentry Logs.
			// Using ["warn", "error"] only — "log" is too noisy (next-intl, react-query).
			Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
		],
		replaysSessionSampleRate: 0,
		replaysOnErrorSampleRate: 1.0,
		debug: false,
	});
};

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
