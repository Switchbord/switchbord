// ---------------------------------------------------------------------------
// Worker Sentry instrumentation (Railway / standalone Node.js process)
// ---------------------------------------------------------------------------
// The worker is a plain Node.js ESM process, NOT a Next.js app, so it uses
// `@sentry/node` directly rather than `@repo/observability` (which wraps
// `@sentry/nextjs` and would try to hook into Next.js internals).
//
// `initWorkerSentry()` must be called as early as possible in the entrypoint —
// after `./load-env` (so SENTRY_DSN is populated from dotenv) but before the
// worker, scheduler, and Realtime listener start, so auto-instrumentation and
// the global error handlers are in place before any work runs.
//
// Railway does NOT set VERCEL_ENV, so we tag environment from NODE_ENV here
// (this is correct for the worker; the Vercel apps prefer VERCEL_ENV).
//
// Missing SENTRY_DSN is a silent no-op: Sentry.init() with an undefined DSN
// does nothing and throws nothing, so local dev without a DSN is unaffected.
// ---------------------------------------------------------------------------

import * as Sentry from "@sentry/node";

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

let initialized = false;

export const initWorkerSentry = (): void => {
	if (initialized || !SENTRY_DSN) {
		return;
	}

	Sentry.init({
		dsn: SENTRY_DSN,
		environment: process.env.NODE_ENV ?? "development",
		tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,
		// Railway sets RAILWAY_DEPLOYMENT_ID per deploy; use it as the release so
		// errors are grouped by deploy and the "regression in release X" view works.
		release: process.env.RAILWAY_DEPLOYMENT_ID ?? undefined,
		integrations: [Sentry.localVariablesIntegration()],
		initialScope: {
			tags: { service: "worker" },
		},
	});

	initialized = true;
};

/**
 * Whether Sentry was actually initialized (DSN present). Lets callers skip
 * building expensive capture context when Sentry is a no-op.
 */
export const isWorkerSentryEnabled = (): boolean => initialized;

export { Sentry };
