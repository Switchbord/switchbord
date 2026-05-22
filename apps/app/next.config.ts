import { config, withAnalyzer } from "@repo/next-config";
import { withLogging, withSentry } from "@repo/observability/next-config";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { env } from "@/env";
import { buildAppContentSecurityPolicy } from "@/lib/app-csp";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/**
 * Origins from which inbound media (PDFs, etc.) may be framed for in-app
 * preview. We derive these from STORAGE_PUBLIC_URL / STORAGE_ENDPOINT at
 * build time so that operators self-hosting on a different storage host
 * (e.g. Railway-MinIO, Cloudflare R2) automatically get a permissive
 * `frame-src` directive without editing CSP by hand.
 */
const storageFrameOrigins = (() => {
	const origins = new Set<string>();
	for (const raw of [
		process.env.STORAGE_PUBLIC_URL,
		process.env.STORAGE_ENDPOINT,
	]) {
		if (!raw) continue;
		try {
			origins.add(new URL(raw).origin);
		} catch {
			// Ignore malformed URLs; CSP stays at default.
		}
	}
	return Array.from(origins);
})();

const frameSrcDirective = ["frame-src 'self'", ...storageFrameOrigins].join(
	" ",
);

const appContentSecurityPolicy =
	buildAppContentSecurityPolicy(frameSrcDirective);

const securityHeaders = [
	{
		key: "Content-Security-Policy",
		value: appContentSecurityPolicy,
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
