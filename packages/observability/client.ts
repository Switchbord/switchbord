import * as Sentry from "@sentry/nextjs";

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

// Prefer VERCEL_ENV for precise environment tagging:
//   production  → live app
//   preview     → PR / branch deploys
//   development → local dev
// Falls back to NODE_ENV when VERCEL_ENV is not set (local, CI, self-hosted).
const SENTRY_ENVIRONMENT =
	process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development";

const isProd = SENTRY_ENVIRONMENT === "production";

export const initializeSentry = (): void => {
	if (!SENTRY_DSN) {
		return;
	}

	Sentry.init({
		dsn: SENTRY_DSN,
		environment: SENTRY_ENVIRONMENT,
		tracesSampleRate: isProd ? 0.1 : 1.0,
		// Capture a full session replay any time an error occurs.
		// Session sampling is off (0) — we only record on errors.
		integrations: [
			Sentry.replayIntegration(),
			// Forward console.log / .warn / .error to Sentry Logs.
			// Requires enableLogs: true below and @sentry/nextjs >=9.41.0.
			Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
		],
		replaysSessionSampleRate: 0,
		replaysOnErrorSampleRate: 1.0,
		// Enable Sentry Logs ingestion (structured log forwarding).
		enableLogs: true,
		debug: false,
	});
};

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
