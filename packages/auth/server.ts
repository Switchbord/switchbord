import "server-only";

import { createServerClient } from "@supabase/ssr";
import {
	isAuthRetryableFetchError,
	type SupabaseClient,
	type User,
} from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { resolveAuthBackend } from "./backend";
import { keys, resolveSupabasePublicKey } from "./keys";

/**
 * The verified identity of the current request.
 *
 * Both fields come only from `supabase.auth.getUser()`, which has Supabase Auth
 * verify the access token. The cookie session (`getSession()`) is never used:
 * auth-js only checks that its fields exist, so on the server its `user` and
 * `app_metadata` are whatever the client wrote (BORD-1119).
 *
 * With `AUTH_BACKEND=cognito` (BORD-1112) both fields come from a Cognito
 * access token verified locally against the user pool JWKS; `userId` is its
 * `uid` claim (the same `auth.users.id`), never Cognito's `sub`.
 */
export interface AuthState {
	readonly userId: string | null;
	readonly user: User | null;
}

const signedOut = (): AuthState => ({ userId: null, user: null });

export const createServerSupabaseClient = async (): Promise<SupabaseClient> => {
	const cookieStore = await cookies();
	const env = keys();

	return createServerClient(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabasePublicKey(env),
		{
			cookies: {
				getAll: () => cookieStore.getAll(),
				setAll: (cookiesToSet) => {
					for (const cookie of cookiesToSet) {
						cookieStore.set(cookie.name, cookie.value, cookie.options);
					}
				},
			},
		},
	);
};

/**
 * Supabase Auth (today's production path, unchanged).
 *
 * Fails closed: when Supabase Auth rejects the token, cannot be reached, or
 * anything throws, the request is treated as signed out and nothing is thrown.
 * Trade-off: during a Supabase Auth outage users look signed out instead of
 * being identified from an unverifiable cookie. Page routes already behave
 * this way through the proxy's own `getUser()` check.
 */
const authWithSupabase = async (): Promise<AuthState> => {
	try {
		const supabase = await createServerSupabaseClient();
		const { data, error } = await supabase.auth.getUser();

		if (error || !data.user) {
			if (isAuthRetryableFetchError(error)) {
				// No token, cookie or path in the log line.
				console.warn(
					`[auth/server] supabase.auth.getUser() failed (status ${error.status}); treating request as signed out`,
				);
			}
			return signedOut();
		}

		return { userId: data.user.id, user: data.user };
	} catch {
		return signedOut();
	}
};

/**
 * Cognito: verify (and refresh if needed) the session cookies. Refreshed
 * cookies are written where Next allows it (route handlers, server actions);
 * in a Server Component the write throws and is ignored, and the proxy
 * refreshes page requests anyway. The Cognito modules are loaded lazily so
 * nothing of them is evaluated while the flag is off.
 */
const resolveCognitoRequest = async () => {
	const cookieStore = await cookies();
	const { resolveCognitoSession } = await import("./cognito/session");
	const result = await resolveCognitoSession({ cookies: cookieStore });
	for (const write of result.cookieWrites) {
		try {
			cookieStore.set(write.name, write.value, write.options);
		} catch {
			// Read-only cookies (Server Component render).
		}
	}
	return result;
};

const authWithCognito = async (): Promise<AuthState> => {
	try {
		const { identity } = await resolveCognitoRequest();
		if (!identity) {
			return signedOut();
		}
		const { toSupabaseUser } = await import("./cognito/user");
		return { userId: identity.uid, user: toSupabaseUser(identity) };
	} catch {
		return signedOut();
	}
};

/**
 * Resolves the signed-in user for the current request, or a null identity.
 * Never throws. `AUTH_BACKEND` selects Supabase Auth (default) or Cognito.
 */
export const auth = async (): Promise<AuthState> =>
	resolveAuthBackend() === "cognito" ? authWithCognito() : authWithSupabase();

/**
 * Server-only: the verified Cognito access token of the current request and
 * its expiry (epoch seconds), refreshed if needed, for a server route that has
 * to hand a short-lived credential to a Cognito-authorised service (RT,
 * ADR §11 P3). Never put it in a URL or a cacheable response. `null` when
 * signed out, on any failure, and always in Supabase mode.
 */
export const getSessionAccessToken = async (): Promise<{
	readonly token: string;
	readonly expiresAt: number;
} | null> => {
	if (resolveAuthBackend() !== "cognito") {
		return null;
	}
	try {
		const { identity, accessToken } = await resolveCognitoRequest();
		return identity && accessToken
			? { token: accessToken, expiresAt: identity.expiresAt }
			: null;
	} catch {
		return null;
	}
};
