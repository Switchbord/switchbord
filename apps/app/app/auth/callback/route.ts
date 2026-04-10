import { createServerSupabaseClient } from "@repo/auth/server";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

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
			const { error } = await supabase.auth.exchangeCodeForSession(code);

			if (!error) {
				// Successful auth — redirect into the app
				const redirectUrl = new URL(next, origin);
				return NextResponse.redirect(redirectUrl);
			}

			console.error("[auth/callback] Code exchange failed:", error.message);
		} catch (err) {
			console.error("[auth/callback] Unexpected error:", err);
		}
	}

	// Fallback — redirect to sign-in with an error hint
	const signInUrl = new URL("/sign-in", origin);
	signInUrl.searchParams.set("error", "auth_callback_failed");
	return NextResponse.redirect(signInUrl);
};
