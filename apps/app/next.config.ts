import { config, withAnalyzer } from "@repo/next-config";
import { withLogging, withSentry } from "@repo/observability/next-config";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { env } from "@/env";
import { buildAppContentSecurityPolicy } from "@/lib/app-csp";
import appPackage from "./package.json";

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
	// BORD-1109: real S3 serves media from the physical bucket's virtual-hosted
	// origin (the /api/media redirect target), so PDFs framed via the route
	// need it in frame-src.
	const s3BucketOrigin =
		process.env.STORAGE_DRIVER?.trim() === "aws_s3" &&
		process.env.STORAGE_BUCKET?.trim() &&
		process.env.STORAGE_REGION?.trim()
			? `https://${process.env.STORAGE_BUCKET.trim()}.s3.${process.env.STORAGE_REGION.trim()}.amazonaws.com`
			: undefined;
	for (const raw of [
		process.env.STORAGE_PUBLIC_URL,
		process.env.STORAGE_ENDPOINT,
		s3BucketOrigin,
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
	// BORD-PERF: expose the release version to the client RUM reporter so
	// client_performance_events rows can pin a regression to a release. Baked at
	// build time from apps/app/package.json (unless already provided via env).
	env: {
		...config.env,
		NEXT_PUBLIC_APP_VERSION:
			process.env.NEXT_PUBLIC_APP_VERSION ?? appPackage.version,
	},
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
