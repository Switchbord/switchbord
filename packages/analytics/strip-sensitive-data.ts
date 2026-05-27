// ---------------------------------------------------------------------------
// Vercel Analytics URL redaction (pure, no React / Next imports)
// ---------------------------------------------------------------------------
// `stripSensitiveData` is the `beforeSend` hook for `<VercelAnalytics />`.
// It runs in the browser before every analytics event leaves the client, so
// keeping it pure (no DOM, no React) lets the unit test exercise the full
// behaviour in node without jsdom and avoids RSC entanglement.
//
// Threat model:
//   - Supabase email confirmation / password reset URLs embed `?code=...`,
//     `?token_hash=...`, `?access_token=...`, `?refresh_token=...`.
//   - Supabase implicit-flow login puts tokens in the URL fragment
//     (`#access_token=...&refresh_token=...`).
//   - Invite links carry an opaque token in the path (`/invite/<token>`).
//
// Any of these reaching Vercel Analytics would forward a real auth credential
// to a third party. The hook scrubs them and forwards a redacted URL; if the
// URL is malformed we drop the event entirely rather than risk leaking.
// ---------------------------------------------------------------------------

import type { BeforeSendEvent } from "@vercel/analytics/next";

export const SENSITIVE_QUERY_PARAMS: ReadonlySet<string> = new Set([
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

export const PATH_TOKEN_PATTERNS: ReadonlyArray<{
	readonly pattern: RegExp;
	readonly replacement: string;
}> = [{ pattern: /\/invite\/[^/?#]+/, replacement: "/invite/[token]" }];

export const stripSensitiveData = (
	event: BeforeSendEvent,
): BeforeSendEvent | null => {
	try {
		const url = new URL(event.url);

		for (const param of SENSITIVE_QUERY_PARAMS) {
			url.searchParams.delete(param);
		}

		// Fragment may contain Supabase implicit-flow tokens — drop entirely.
		url.hash = "";

		let pathname = url.pathname;
		for (const { pattern, replacement } of PATH_TOKEN_PATTERNS) {
			pathname = pathname.replace(pattern, replacement);
		}
		url.pathname = pathname;

		return { ...event, url: url.toString() };
	} catch {
		return null;
	}
};
