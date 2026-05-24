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
		// Capture a full session replay any time an error occurs.
		// Session sampling is off (0) — we only record on errors.
		integrations: [Sentry.replayIntegration()],
		replaysSessionSampleRate: 0,
		replaysOnErrorSampleRate: 1.0,
		debug: false,
	});
};

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
