import { withSentryConfig } from "@sentry/nextjs";
import type { NextConfig } from "next";

export const withSentry = (config: NextConfig): NextConfig => {
	return withSentryConfig(config, {
		// Suppresses source map uploading logs during build
		silent: true,

		// Upload a larger set of source maps for prettier stack traces (increases build time)
		widenClientFileUpload: true,

		// Automatically tree-shake Sentry logger statements to reduce bundle size
		disableLogger: true,

		// Auth token for source map uploads (reads SENTRY_AUTH_TOKEN from env)
		authToken: process.env.SENTRY_AUTH_TOKEN,

		// Org and project for source map uploads
		org: process.env.SENTRY_ORG,
		project: process.env.SENTRY_PROJECT,
	});
};

export const withLogging = <T extends object>(config: T): T => config;
