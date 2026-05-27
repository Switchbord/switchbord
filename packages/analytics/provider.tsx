import { GoogleAnalytics } from "@next/third-parties/google";
import type { BeforeSendEvent } from "@vercel/analytics/next";
import { Analytics as VercelAnalytics } from "@vercel/analytics/next";
import type { ReactNode } from "react";
import { keys } from "./keys";

interface AnalyticsProviderProps {
	readonly children: ReactNode;
}

const { NEXT_PUBLIC_GA_MEASUREMENT_ID } = keys();

/**
 * Query parameters that must never be forwarded to Vercel Analytics.
 * Covers Supabase auth flows (?code=, ?token_hash=) and invite links.
 */
const SENSITIVE_QUERY_PARAMS = new Set([
	"code",
	"token",
	"token_hash",
	"access_token",
	"refresh_token",
	"invite_token",
	"reset_token",
	"key",
	"secret",
]);

/**
 * Route segments that carry real token values in the URL path.
 * Replace /invite/<actual-token> with /invite/[token] before forwarding.
 * Note: event.url is the real browser URL, not the Next.js route pattern.
 */
const PATH_TOKEN_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
	{ pattern: /\/invite\/[^/?#]+/, replacement: "/invite/[token]" },
];

const stripSensitiveData = (event: BeforeSendEvent): BeforeSendEvent | null => {
	try {
		const url = new URL(event.url);

		// Strip sensitive query parameters.
		for (const param of SENSITIVE_QUERY_PARAMS) {
			url.searchParams.delete(param);
		}

		// Strip fragment entirely — Supabase implicit-flow embeds tokens in the
		// hash (e.g. #access_token=...) and fragments are included in event.url.
		url.hash = "";

		// Redact known path-segment tokens (event.url is the real browser URL,
		// not the abstract Next.js route template).
		let pathname = url.pathname;
		for (const { pattern, replacement } of PATH_TOKEN_PATTERNS) {
			pathname = pathname.replace(pattern, replacement);
		}
		url.pathname = pathname;

		return { ...event, url: url.toString() };
	} catch {
		// Malformed URL — drop the event rather than forward it unfiltered.
		return null;
	}
};

export const AnalyticsProvider = ({ children }: AnalyticsProviderProps) => (
	<>
		{children}
		<VercelAnalytics beforeSend={stripSensitiveData} />
		{NEXT_PUBLIC_GA_MEASUREMENT_ID && (
			<GoogleAnalytics gaId={NEXT_PUBLIC_GA_MEASUREMENT_ID} />
		)}
	</>
);
