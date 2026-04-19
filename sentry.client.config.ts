/**
 * Sentry client-side configuration.
 * This file is placed at the monorepo root for reference.
 * The actual client config used by the app is at apps/app/sentry.client.config.ts.
 *
 * Requires NEXT_PUBLIC_SENTRY_DSN environment variable.
 * No-op if the variable is not set.
 */
import * as Sentry from "@sentry/nextjs";

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

if (SENTRY_DSN) {
	Sentry.init({
		dsn: SENTRY_DSN,
		environment: process.env.NODE_ENV ?? "development",
		tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,
		replaysSessionSampleRate: 0,
		replaysOnErrorSampleRate: 1.0,
		debug: false,
	});
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
