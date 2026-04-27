import { config, withAnalyzer } from "@repo/next-config";
import { withLogging, withSentry } from "@repo/observability/next-config";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { env } from "@/env";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const securityHeaders = [
	{
		key: "Content-Security-Policy",
		value: [
			"default-src 'self'",
			"script-src 'self' 'unsafe-inline' 'unsafe-eval' https://eu-assets.i.posthog.com https://fpnpmcdn.net https://fpjscdn.net https://browser.sentry-cdn.com https://js.sentry-cdn.com",
			"style-src 'self' 'unsafe-inline'",
			"img-src 'self' data: blob: https:",
			"media-src 'self' blob: https:",
			"font-src 'self' data:",
			"connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.linear.app https://api.anthropic.com https://api.openai.com https://us.i.posthog.com https://us.posthog.com https://eu.i.posthog.com https://eu.posthog.com https://eu-assets.i.posthog.com https://fpnpmcdn.net https://fpjscdn.net https://*.fpjs.io https://*.ingest.sentry.io https://*.ingest.de.sentry.io",
			"worker-src 'self' blob:",
			"frame-ancestors 'none'",
		].join("; "),
	},
	{
		key: "Strict-Transport-Security",
		value: "max-age=31536000; includeSubDomains; preload",
	},
	{
		key: "X-Frame-Options",
		value: "DENY",
	},
	{
		key: "X-Content-Type-Options",
		value: "nosniff",
	},
	{
		key: "Referrer-Policy",
		value: "strict-origin-when-cross-origin",
	},
	{
		key: "Permissions-Policy",
		value: "camera=(), microphone=(), geolocation=(), payment=()",
	},
];

const appConfig: NextConfig = {
	...config,
	async redirects() {
		return [
			{
				source: "/settings/providers",
				destination: "/settings/integrations/channels/whatsapp",
				permanent: true,
			},
			{
				source: "/welcome",
				destination: "/settings/getting-started",
				permanent: true,
			},
		];
	},
	async headers() {
		return [
			{
				source: "/(.*)",
				headers: securityHeaders,
			},
		];
	},
};

let nextConfig: NextConfig = withLogging(appConfig);
nextConfig = withNextIntl(nextConfig);

if (env.VERCEL) {
	nextConfig = withSentry(nextConfig);
}

if (env.ANALYZE === "true") {
	nextConfig = withAnalyzer(nextConfig);
}

export default nextConfig;
