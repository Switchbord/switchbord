import { config, withAnalyzer } from "@repo/next-config";
import { withLogging, withSentry } from "@repo/observability/next-config";
import type { NextConfig } from "next";
import { env } from "@/env";

// BORD-160: Security headers for the public API surface.
// Nosecone middleware also applies these at runtime, but we add them here
// so they appear even for routes that bypass the matcher (e.g. static assets).
const apiSecurityHeaders = [
	{
		key: "X-Content-Type-Options",
		value: "nosniff",
	},
	{
		key: "X-Frame-Options",
		value: "DENY",
	},
	{
		key: "Strict-Transport-Security",
		value: "max-age=31536000; includeSubDomains; preload",
	},
	{
		key: "Referrer-Policy",
		value: "no-referrer",
	},
];

const apiConfig: NextConfig = {
	...config,
	async headers() {
		return [
			{
				source: "/(.*)",
				headers: apiSecurityHeaders,
			},
		];
	},
};

let nextConfig: NextConfig = withLogging(apiConfig);

if (env.VERCEL) {
	nextConfig = withSentry(nextConfig);
}

if (env.ANALYZE === "true") {
	nextConfig = withAnalyzer(nextConfig);
}

export default nextConfig;
