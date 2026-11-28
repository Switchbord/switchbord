/**
 * The Supabase values the browser client needs, without zod.
 *
 * `keys()` (./keys.ts) validates with `createEnv` + zod. That stays the check
 * on the server (server.ts, proxy.ts) and at build time (apps/app/env.ts, which
 * next.config.ts imports). Calling it from the browser client shipped all of
 * zod (~264 KB raw) to every route, sign-in included. Next.js inlines
 * `process.env.NEXT_PUBLIC_*` at build time, so the browser reads them here
 * with the same defaults and the same checks as `keys()`.
 */

// keys.ts imports these, so the server and the browser share one default.
export const DEFAULT_SUPABASE_URL = "http://127.0.0.1:54321";
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
	"local-development-publishable-key";

export type SupabasePublicEnv = {
	readonly NEXT_PUBLIC_SUPABASE_URL?: string;
	readonly NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string;
	readonly NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
};

export type BrowserSupabaseConfig = {
	readonly url: string;
	readonly publicKey: string;
};

const isUrl = (value: string): boolean => {
	try {
		return Boolean(new URL(value));
	} catch {
		return false;
	}
};

// keys(): z.string().min(1).optional() on the trimmed value.
const optionalKey = (
	name: keyof SupabasePublicEnv,
	value: string | undefined,
): string | undefined => {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (!trimmed) {
		throw new Error(
			`[auth] ${name} is set but empty. Set it to the Supabase project's public key, or unset it.`,
		);
	}
	return trimmed;
};

export const readBrowserSupabaseConfig = (
	env: SupabasePublicEnv = {
		// Literal reads, so Next.js inlines the values into the client bundle.
		NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
		NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
			process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
		NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
	},
): BrowserSupabaseConfig => {
	// keys(): z.string().url().default(DEFAULT_SUPABASE_URL) on the trimmed value.
	const url = (env.NEXT_PUBLIC_SUPABASE_URL ?? DEFAULT_SUPABASE_URL).trim();
	if (!url) {
		throw new Error(
			"[auth] NEXT_PUBLIC_SUPABASE_URL is set but empty. Set it to the Supabase project URL, or unset it for local development.",
		);
	}
	if (!isUrl(url)) {
		throw new Error(
			"[auth] NEXT_PUBLIC_SUPABASE_URL is not a valid URL. Set it to the Supabase project URL.",
		);
	}

	const publishableKey = optionalKey(
		"NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
		env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
	);
	const anonKey = optionalKey(
		"NEXT_PUBLIC_SUPABASE_ANON_KEY",
		env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
	);

	// Same order as resolveSupabasePublicKey in keys.ts.
	return {
		url,
		publicKey: publishableKey ?? anonKey ?? DEFAULT_SUPABASE_PUBLISHABLE_KEY,
	};
};
