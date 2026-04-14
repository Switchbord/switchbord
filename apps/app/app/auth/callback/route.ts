import { analytics } from "@repo/analytics/server";
import { createServerSupabaseClient } from "@repo/auth/server";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/**
 * Validates that a redirect URL is safe (same-origin or trusted host).
 * Prevents open redirect attacks via the `next` query parameter.
 */
function isSafeRedirect(url: string): boolean {
	if (url.startsWith("/") && !url.startsWith("//")) return true;
	try {
		const parsed = new URL(url);
		return ["app.switchbord.ai", "localhost"].some(
			(host) =>
				parsed.hostname === host || parsed.hostname.endsWith("." + host),
		);
	} catch {
		return false;
	}
}

/**
 * Supabase Auth callback handler.
 *
 * After a user confirms their email (or completes an OAuth flow), Supabase
 * redirects here with a `code` query parameter. We exchange that code for a
 * session, then redirect the user into the app.
 *
 * The redirect target is determined by:
 *   1. A `next` query parameter (if provided and same-origin)
 *   2. The app root `/` (default)
 *
 * On failure we redirect to `/sign-in` with an error hint so the user can
 * try again instead of seeing a crash page.
 */
export const GET = async (request: NextRequest) => {
	const { searchParams, origin } = new URL(request.url);
	const code = searchParams.get("code");
	const next = searchParams.get("next") ?? "/";

	if (code) {
		try {
			const supabase = await createServerSupabaseClient();
			const {
				data: { session },
				error,
			} = await supabase.auth.exchangeCodeForSession(code);

			if (!error && session?.user) {
				const userId = session.user.id;

				// Fire user_authenticated for every successful session exchange.
				// Additionally fire user_signed_up when this is a brand-new account
				// (created_at == last_sign_in_at within a 10s window).
				const createdAt = new Date(session.user.created_at).getTime();
				const lastSignIn = session.user.last_sign_in_at
					? new Date(session.user.last_sign_in_at).getTime()
					: null;
				const isNewUser =
					lastSignIn !== null && Math.abs(lastSignIn - createdAt) < 10_000;

				analytics?.capture({
					distinctId: userId,
					event: "user_authenticated",
					properties: {
						provider: session.user.app_metadata?.provider ?? "email",
					},
				});

				if (isNewUser) {
					analytics?.capture({
						distinctId: userId,
						event: "user_signed_up",
						properties: {
							provider: session.user.app_metadata?.provider ?? "email",
						},
					});
				}

				await analytics?.shutdown();

				// Successful auth — redirect into the app (validated safe target)
				const safeNext = isSafeRedirect(next) ? next : "/";
				const redirectUrl = new URL(safeNext, origin);
				return NextResponse.redirect(redirectUrl);
			}

			console.error(
				"[auth/callback] Code exchange failed:",
				error?.message ?? "no session",
			);
		} catch (err) {
			console.error("[auth/callback] Unexpected error:", err);
		}
	}

	// Fallback — redirect to sign-in with an error hint
	const signInUrl = new URL("/sign-in", origin);
	signInUrl.searchParams.set("error", "auth_callback_failed");
	return NextResponse.redirect(signInUrl);
};
