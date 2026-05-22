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
// Third-party script domains required by PostHog, Fingerprint, Sentry, and
// Meta Pixel. These must appear in both scriptSrc and scriptSrcElem so that
// the report-only policy accurately reflects the enforcement policy in
// apps/app/lib/app-csp.ts (Chrome 148+ treats the two directives
// independently — scriptSrc is no longer a fallback for <script> elements
// when scriptSrcElem is present).
const THIRD_PARTY_SCRIPT_DOMAINS = [
	"https://eu-assets.i.posthog.com",
	"https://fpnpmcdn.net",
	"https://fpjscdn.net",
	"https://browser.sentry-cdn.com",
	"https://js.sentry-cdn.com",
	"https://connect.facebook.net",
] as const;

export const noseconeOptions: Options = {
	...defaults,
	contentSecurityPolicy: {
		directives: {
			defaultSrc: ["'self'"],
			scriptSrc: [
				"'self'",
				"'unsafe-inline'",
				"'unsafe-eval'",
				...THIRD_PARTY_SCRIPT_DOMAINS,
			],
			// scriptSrcElem is enforced independently from scriptSrc in Chrome 148+.
			// Does NOT need 'unsafe-eval' (only required for JS eval, not <script> tags).
			scriptSrcElem: [
				"'self'",
				"'unsafe-inline'",
				...THIRD_PARTY_SCRIPT_DOMAINS,
			],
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
			// Required for PostHog and Fingerprint web workers loaded from blob: URLs.
			workerSrc: ["'self'", "blob:"],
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
