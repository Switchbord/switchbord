import { createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { resolveAuthBackend, resolveAuthRequestTimeoutMs } from "./backend";
import type { CookieWrite } from "./cognito/cookies";
import { keys, resolveSupabasePublicKey } from "./keys";

export interface SessionUpdateResult {
	readonly response: NextResponse;
	readonly userId: string | null;
	readonly degraded: boolean;
	readonly degradedReason: AuthDegradedReason | null;
}

export type AuthDegradedReason = "timeout" | "error";

const HEADER_AUTH_DEGRADED = "x-auth-degraded";
const HEADER_AUTH_DEGRADED_REASON = "x-auth-degraded-reason";

/**
 * Hard timeout for `supabase.auth.getUser()` (and, in cognito mode, the token
 * refresh): AUTH_PROXY_GETUSER_TIMEOUT_MS, default 2000 ms, clamped to
 * 250..8000 ms. See `resolveAuthRequestTimeoutMs` in ./backend.
 */
const resolveGetUserTimeoutMs = (): number => resolveAuthRequestTimeoutMs();

const TIMEOUT_SENTINEL = Symbol("auth.getUser.timeout");

const withTimeout = async <T>(
	promise: Promise<T>,
	timeoutMs: number,
): Promise<T | typeof TIMEOUT_SENTINEL> => {
	let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
	try {
		return await Promise.race<T | typeof TIMEOUT_SENTINEL>([
			promise,
			new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
				timeoutHandle = setTimeout(() => resolve(TIMEOUT_SENTINEL), timeoutMs);
			}),
		]);
	} finally {
		if (timeoutHandle) {
			clearTimeout(timeoutHandle);
		}
	}
};

const stampDegraded = (
	response: NextResponse,
	reason: AuthDegradedReason,
): void => {
	response.headers.set(HEADER_AUTH_DEGRADED, "1");
	response.headers.set(HEADER_AUTH_DEGRADED_REASON, reason);
};

/**
 * Refreshes the session for a page request and reports who is signed in.
 * `AUTH_BACKEND` selects Supabase Auth (default, unchanged) or Cognito.
 */
export const updateSession = async (
	request: NextRequest,
): Promise<SessionUpdateResult> =>
	resolveAuthBackend() === "cognito"
		? updateCognitoSession(request)
		: updateSupabaseSession(request);

const updateSupabaseSession = async (
	request: NextRequest,
): Promise<SessionUpdateResult> => {
	let supabaseResponse = NextResponse.next({
		request,
	});

	const env = keys();
	const supabase = createServerClient(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabasePublicKey(env),
		{
			cookies: {
				getAll() {
					return request.cookies.getAll();
				},
				setAll(cookiesToSet) {
					for (const { name, value } of cookiesToSet) {
						request.cookies.set(name, value);
					}

					supabaseResponse = NextResponse.next({
						request,
					});

					for (const { name, value, options } of cookiesToSet) {
						supabaseResponse.cookies.set(name, value, options);
					}
				},
			},
		},
	);

	let userId: string | null = null;
	let degraded = false;
	let degradedReason: AuthDegradedReason | null = null;

	const timeoutMs = resolveGetUserTimeoutMs();

	try {
		const result = await withTimeout(supabase.auth.getUser(), timeoutMs);

		if (result === TIMEOUT_SENTINEL) {
			degraded = true;
			degradedReason = "timeout";
			// One concise warn line per stalled request. We deliberately do not
			// log cookies, headers, or path so this is safe for shared log sinks.
			console.warn(
				`[auth/proxy] supabase.auth.getUser() timed out after ${timeoutMs}ms; treating request as unauthenticated`,
			);
		} else {
			userId = result.data.user?.id ?? null;
		}
	} catch (error) {
		// Anonymous and bootstrapping flows are allowed while auth is still being wired.
		degraded = true;
		degradedReason = "error";
		console.warn(
			`[auth/proxy] supabase.auth.getUser() threw; treating request as unauthenticated: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	}

	if (degraded && degradedReason) {
		stampDegraded(supabaseResponse, degradedReason);
	}

	return {
		response: supabaseResponse,
		userId,
		degraded,
		degradedReason,
	};
};

/**
 * Cognito (BORD-1112): verify the access cookie locally, refresh it when it is
 * expired or about to expire. Refreshed or cleared cookies are applied to the
 * forwarded request (so Server Components see the new token) and to the
 * response (`Set-Cookie`, copied onto redirects by apps/app/proxy.ts). When
 * Cognito is unreachable the request is unauthenticated, the cookies are kept
 * and the degraded headers are stamped, like the Supabase timeout path.
 */
const updateCognitoSession = async (
	request: NextRequest,
): Promise<SessionUpdateResult> => {
	let userId: string | null = null;
	let degradedReason: AuthDegradedReason | null = null;
	let cookieWrites: readonly CookieWrite[] = [];

	try {
		const { resolveCognitoSession } = await import("./cognito/session");
		const result = await resolveCognitoSession({ cookies: request.cookies });
		userId = result.identity?.uid ?? null;
		degradedReason = result.degradedReason;
		cookieWrites = result.cookieWrites;
	} catch (error) {
		degradedReason = "error";
		// Error class only: no token, cookie, config value or path.
		console.warn(
			`[auth/proxy] cognito session check failed (${
				error instanceof Error ? error.name : "unknown"
			}); treating request as unauthenticated`,
		);
	}

	for (const write of cookieWrites) {
		if (write.options.maxAge === 0) {
			request.cookies.delete(write.name);
		} else {
			request.cookies.set(write.name, write.value);
		}
	}

	const response = NextResponse.next({
		request,
	});

	for (const write of cookieWrites) {
		response.cookies.set(write.name, write.value, write.options);
	}

	if (degradedReason) {
		stampDegraded(response, degradedReason);
	}

	return {
		response,
		userId,
		degraded: degradedReason !== null,
		degradedReason,
	};
};

export const mergeProxyResponses = (
	baseResponse: NextResponse,
	overlayResponse: Response,
): NextResponse => {
	for (const [headerName, headerValue] of overlayResponse.headers.entries()) {
		if (headerName.toLowerCase() === "set-cookie") {
			continue;
		}

		baseResponse.headers.set(headerName, headerValue);
	}

	return baseResponse;
};
