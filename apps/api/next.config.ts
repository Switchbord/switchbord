import { config, withAnalyzer } from "@repo/next-config";
import { withLogging, withSentry } from "@repo/observability/next-config";
import type { NextConfig } from "next";
import { env } from "@/env";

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

let nextConfig: NextConfig = {
	...withLogging(config),
	async headers() {
		return [
			{
				source: "/(.*)",
				headers: apiSecurityHeaders,
			},
		];
	},
};

if (env.VERCEL) {
	nextConfig = withSentry(nextConfig);
}

if (env.ANALYZE === "true") {
	nextConfig = withAnalyzer(nextConfig);
}

export default nextConfig;
