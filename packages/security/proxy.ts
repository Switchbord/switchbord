import {
	createMiddleware,
	defaults,
	type Options,
	withVercelToolbar,
} from "@nosecone/next";

// ---------------------------------------------------------------------------
// Sentry CSP reporting endpoint (public ingest URL — safe to hardcode)
// ---------------------------------------------------------------------------
const SENTRY_CSP_REPORT_URI =
	"https://o4511253483159552.ingest.de.sentry.io/api/4511253489713232/security/?sentry_key=a0c3e8a97bec268d56ec0e49eb026746";

// ---------------------------------------------------------------------------
// Nosecone options
// ---------------------------------------------------------------------------
// CSP is enabled with a permissive policy in report-only mode so we can
// observe violations in Sentry without blocking anything. Directives can be
// tightened per-app over time once the violation reports are understood.
// ---------------------------------------------------------------------------
export const noseconeOptions: Options = {
	...defaults,
	contentSecurityPolicy: {
		directives: {
			// Permissive defaults — tighten per-app over time
			defaultSrc: ["'self'"],
			scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
			styleSrc: ["'self'", "'unsafe-inline'"],
			imgSrc: ["'self'", "data:", "blob:", "https:"],
			fontSrc: ["'self'", "data:"],
			connectSrc: [
				"'self'",
				"https:",
				"wss://*.supabase.co",
				"wss://jazlpcbhkjtsbxeevesq.supabase.co",
			],
			mediaSrc: ["'self'", "blob:", "https:"],
			objectSrc: ["'none'"],
			frameAncestors: ["'none'"],
			reportUri: [SENTRY_CSP_REPORT_URI],
		},
	},
};

export const noseconeOptionsWithToolbar: Options =
	withVercelToolbar(noseconeOptions);

// ---------------------------------------------------------------------------
// securityMiddleware — wraps nosecone's createMiddleware and promotes the
// Content-Security-Policy header to Content-Security-Policy-Report-Only so
// the policy is observed (violations reported to Sentry) but never enforced.
// ---------------------------------------------------------------------------
export function securityMiddleware(
	options: Options = noseconeOptions,
): () => Promise<Response> {
	const inner = createMiddleware(options);
	return async () => {
		const response = await inner();
		const csp = response.headers.get("content-security-policy");
		if (csp !== null) {
			response.headers.delete("content-security-policy");
			response.headers.set("content-security-policy-report-only", csp);
		}
		return response;
	};
}
