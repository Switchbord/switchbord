import "server-only";

import { createServerClient } from "@supabase/ssr";
import type { Session, SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { keys, resolveSupabasePublicKey } from "./keys";

export interface AuthState {
	readonly userId: string | null;
	readonly user: User | null;
	readonly session: Session | null;
}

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

export const auth = async (): Promise<AuthState> => {
	try {
		const supabase = await createServerSupabaseClient();
		const [
			{
				data: { user },
			},
			{
				data: { session },
			},
		] = await Promise.all([
			supabase.auth.getUser(),
			supabase.auth.getSession(),
		]);

		return {
			userId: user?.id ?? session?.user.id ?? null,
			user: user ?? session?.user ?? null,
			session: session ?? null,
		};
	} catch {
		return {
			userId: null,
			user: null,
			session: null,
		};
	}
};
