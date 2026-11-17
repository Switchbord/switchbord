import "server-only";

import { createServerClient } from "@supabase/ssr";
import {
	isAuthRetryableFetchError,
	type SupabaseClient,
	type User,
} from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { keys, resolveSupabasePublicKey } from "./keys";

/**
 * The verified identity of the current request.
 *
 * Both fields come only from `supabase.auth.getUser()`, which has Supabase Auth
 * verify the access token. The cookie session (`getSession()`) is never used:
 * auth-js only checks that its fields exist, so on the server its `user` and
 * `app_metadata` are whatever the client wrote (BORD-1119).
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
 * Resolves the signed-in user for the current request, or a null identity.
 *
 * Fails closed: when Supabase Auth rejects the token, cannot be reached, or
 * anything throws, the request is treated as signed out and nothing is thrown.
 * Trade-off: during a Supabase Auth outage users look signed out instead of
 * being identified from an unverifiable cookie. Page routes already behave
 * this way through the proxy's own `getUser()` check.
 */
export const auth = async (): Promise<AuthState> => {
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
