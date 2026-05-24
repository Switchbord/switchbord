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
		integrations: [
			// Forward console.warn and console.error to Sentry Logs.
			// Using ["warn", "error"] only — "log" is too noisy (next-intl, react-query).
			Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
		],
		debug: false,
	});
};
