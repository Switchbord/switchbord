import { createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { keys, resolveSupabasePublicKey } from "./keys";

export interface SessionUpdateResult {
	readonly response: NextResponse;
	readonly userId: string | null;
	readonly degraded: boolean;
	readonly degradedReason: AuthDegradedReason | null;
}

export type AuthDegradedReason = "timeout" | "error";

/**
 * Default hard timeout for `supabase.auth.getUser()` invoked from the edge
 * proxy. Picked to be lower than every Vercel middleware budget (5s on Hobby,
 * 25s on Pro for `nodejs` middleware) so a stalled GoTrue / Supavisor pool
 * never cascades into a `MIDDLEWARE_INVOCATION_TIMEOUT` 504.
 *
 * Tunable via the `AUTH_PROXY_GETUSER_TIMEOUT_MS` env var so we can dial it
 * down further during an incident without a redeploy of every consumer.
 */
const DEFAULT_GETUSER_TIMEOUT_MS = 2000;
const MIN_GETUSER_TIMEOUT_MS = 250;
const MAX_GETUSER_TIMEOUT_MS = 8000;

const HEADER_AUTH_DEGRADED = "x-auth-degraded";
const HEADER_AUTH_DEGRADED_REASON = "x-auth-degraded-reason";

const resolveGetUserTimeoutMs = (): number => {
	const raw = process.env.AUTH_PROXY_GETUSER_TIMEOUT_MS;
	if (!raw) {
		return DEFAULT_GETUSER_TIMEOUT_MS;
	}
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed)) {
		return DEFAULT_GETUSER_TIMEOUT_MS;
	}
	if (parsed < MIN_GETUSER_TIMEOUT_MS) {
		return MIN_GETUSER_TIMEOUT_MS;
	}
	if (parsed > MAX_GETUSER_TIMEOUT_MS) {
		return MAX_GETUSER_TIMEOUT_MS;
	}
	return parsed;
};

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

export const updateSession = async (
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
