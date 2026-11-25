import { analytics } from "@repo/analytics/server";
import { resolveAuthBackend } from "@repo/auth/backend";
import { parseSafeNextPath } from "@repo/auth/components/redirect-paths";
import { createServerSupabaseClient } from "@repo/auth/server";
import {
	getUserSettingsProfile,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import type { OperatorAccessState } from "@repo/domain";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { LOCALE_COOKIE, type Locale, locales } from "@/i18n/routing";

/**
 * Validates that a redirect URL is safe (same-origin or trusted host).
 * Prevents open redirect attacks via the `next` query parameter.
 */
function isSafeRedirect(url: string): boolean {
	return Boolean(parseSafeNextPath(url));
}

/**
 * Determines the post-authentication redirect path based on the operator's
 * workspace access state.
 *
 * - no_workspace  → /create-workspace  (user must create a workspace first)
 * - pending_access → /pending-access  (user has an unconfirmed invite or pending access)
 * - /invite/* next → preserve the app-level invite acceptance page after auth
 * - active       → validated `next` param or "/" (root page routes to /inbox or /setup)
 */
function resolvePostAuthRedirect(
	access: OperatorAccessState,
	next: string | null,
): string {
	if (access.status === "no_workspace") return "/create-workspace";
	if (access.status === "pending_access") return "/pending-access";

	// active: respect the `next` param if it's a safe internal route.
	// Otherwise fall back to "/" which routes to /inbox or /setup based on
	// onboarding completion.
	if (next && isSafeRedirect(next)) return next;
	return "/";
}

function resolveTokenHashNextPath(input: {
	readonly next: string | null;
	readonly origin: string;
	readonly redirectTo: string | null;
}): string {
	if (input.next && isSafeRedirect(input.next)) return input.next;

	if (!input.redirectTo) return "/";

	try {
		const redirectUrl = new URL(input.redirectTo);
		const isAllowedCallback =
			redirectUrl.pathname === "/auth/callback" &&
			(redirectUrl.origin === input.origin ||
				redirectUrl.origin === "https://app.switchbord.ai" ||
				redirectUrl.origin === "http://localhost:3000");
		if (!isAllowedCallback) return "/";

		const nestedNext = redirectUrl.searchParams.get("next");
		return nestedNext && isSafeRedirect(nestedNext) ? nestedNext : "/";
	} catch {
		return "/";
	}
}

/**
 * `AUTH_BACKEND=cognito` (BORD-1112, ADR §3.5). Our Cognito emails link here
 * with `token_hash = base64url(cognito username) + "." + code` (PR C).
 *
 * - `type=signup`: ConfirmSignUp, then `/sign-in` (keeping a safe `next`).
 *   Unlike GoTrue this does not sign the user in: they sign in once more.
 * - `type=recovery`: the username and code go into the httpOnly recovery
 *   cookie and the user lands on `/update-password`; no Cognito call on GET
 *   (the code is spent only when the new password is submitted).
 * - Anything else (other types, a PKCE `code`, a malformed token_hash) fails.
 */
const handleCognitoCallback = async (
	searchParams: URLSearchParams,
	origin: string,
): Promise<NextResponse> => {
	const failed = () => {
		const signInUrl = new URL("/sign-in", origin);
		signInUrl.searchParams.set("error", "auth_callback_failed");
		return NextResponse.redirect(signInUrl);
	};

	const type = searchParams.get("type");
	if (searchParams.has("code") || (type !== "signup" && type !== "recovery")) {
		return failed();
	}

	try {
		const { parseCognitoTokenHash } = await import(
			"@repo/auth/cognito/token-hash"
		);
		const link = parseCognitoTokenHash(searchParams.get("token_hash"));
		if (!link) {
			return failed();
		}

		if (type === "recovery") {
			const { writeRecoveryCookie } = await import(
				"@repo/auth/cognito/cookies"
			);
			const response = NextResponse.redirect(
				new URL("/update-password", origin),
			);
			// Throws for a value the session layer would not read back.
			writeRecoveryCookie(response.cookies, link);
			return response;
		}

		const { confirmSignUp, createCognitoFlowDeps } = await import(
			"@repo/auth/cognito/flows"
		);
		const result = await confirmSignUp(await createCognitoFlowDeps(), link);
		if (!result.ok) {
			console.error(
				`[auth/callback] Cognito confirmation failed: ${result.error}`,
			);
			return failed();
		}

		const nextPath = resolveTokenHashNextPath({
			next: searchParams.get("next"),
			origin,
			redirectTo: searchParams.get("redirect_to"),
		});
		const signInUrl = new URL("/sign-in", origin);
		if (nextPath !== "/") {
			signInUrl.searchParams.set("next", nextPath);
		}
		return NextResponse.redirect(signInUrl);
	} catch (err) {
		console.error(
			"[auth/callback] Cognito link handling error:",
			err instanceof Error ? err.name : "unknown",
		);
		return failed();
	}
};

/**
 * Supabase Auth callback handler.
 *
 * After a user confirms their email (password sign-up) or completes an
 * OAuth / magic-link flow, Supabase redirects here with a `code` query
 * parameter. We exchange that code for a session, then redirect the user
 * to the appropriate page based on their workspace access state:
 *
 *   - no_workspace   → /create-workspace
 *   - pending_access → /pending-access
 *   - active         → validated `next` param, or "/" (which routes to /inbox or /setup)
 *
 * The `next` query parameter is only honoured for users with `active` access
 * and must pass same-origin validation (no open redirect).
 *
 * On failure we redirect to `/sign-in` with an error hint so the user can
 * try again instead of seeing a crash page.
 */
export const GET = async (request: NextRequest) => {
	const { searchParams, origin } = new URL(request.url);
	if (resolveAuthBackend() === "cognito") {
		return handleCognitoCallback(searchParams, origin);
	}

	const code = searchParams.get("code");
	const next = searchParams.get("next");
	const redirectTo = searchParams.get("redirect_to");

	// Handle OTP token_hash flows (password recovery, email confirmation, invite)
	// This is the PKCE token_hash path used when email templates link to
	// /auth/callback?token_hash=...&type=recovery&next=/update-password
	const tokenHash = searchParams.get("token_hash");
	const type = searchParams.get("type") as
		| import("@supabase/supabase-js").EmailOtpType
		| null;

	if (tokenHash && type) {
		try {
			const supabase = await createServerSupabaseClient();
			const { error } = await supabase.auth.verifyOtp({
				type,
				token_hash: tokenHash,
			});
			if (!error) {
				const redirectUrl = new URL(
					resolveTokenHashNextPath({ next, origin, redirectTo }),
					origin,
				);
				return NextResponse.redirect(redirectUrl);
			}
			console.error("[auth/callback] OTP verification failed:", error.message);
		} catch (err) {
			console.error("[auth/callback] OTP verification error:", err);
		}
		// OTP failed — redirect to sign-in with error
		const signInUrl = new URL("/sign-in", origin);
		signInUrl.searchParams.set("error", "auth_callback_failed");
		return NextResponse.redirect(signInUrl);
	}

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

				// App-level invite links must stay pending until the user lands on
				// /invite/[token] and explicitly accepts them. If we resolve workspace
				// access here first, matching-email invites can be auto-accepted and the
				// invite token page becomes invalid before the user sees it.
				// Password-update callbacks also need to bypass workspace routing so
				// unprovisioned users can set their credential first.
				if (
					next &&
					isSafeRedirect(next) &&
					(next.startsWith("/invite/") || next === "/update-password")
				) {
					const redirectUrl = new URL(next, origin);
					return NextResponse.redirect(redirectUrl);
				}

				// Resolve the user's workspace access state to determine where to
				// redirect after authentication.
				let redirectPath: string;
				let access: OperatorAccessState | null = null;
				try {
					access = await resolveOperatorWorkspaceAccess({
						userId,
						email: session.user.email,
						emailConfirmed: Boolean(session.user.email_confirmed_at),
						userMetadata: session.user.user_metadata as Record<string, unknown>,
					});
					redirectPath = resolvePostAuthRedirect(access, next);
				} catch (err) {
					console.error(
						"[auth/callback] Failed to resolve operator access:",
						err,
					);
					// Fallback: use validated `next` or root.
					redirectPath = next && isSafeRedirect(next) ? next : "/";
				}

				const redirectUrl = new URL(redirectPath, origin);
				const redirectResponse = NextResponse.redirect(redirectUrl);

				// Hydrate the locale cookie from the user's DB preference so the
				// device serves the right language immediately, even on a fresh browser.
				// Best-effort: skip silently if the DB fetch fails.
				try {
					if (access?.status === "active" && access.workspace) {
						const profile = await getUserSettingsProfile({
							workspaceId: access.workspace.id,
							userId,
							email: session.user.email ?? null,
						});
						if (locales.includes(profile.locale as Locale)) {
							redirectResponse.cookies.set(LOCALE_COOKIE, profile.locale, {
								path: "/",
								maxAge: 60 * 60 * 24 * 365,
								sameSite: "lax",
								httpOnly: false,
							});
						}
					}
				} catch {
					// Non-fatal — locale cookie will be set on next settings save.
				}

				return redirectResponse;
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
