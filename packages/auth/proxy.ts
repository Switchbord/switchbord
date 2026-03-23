import { createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { keys, resolveSupabasePublicKey } from "./keys";

export const updateSession = async (
	request: NextRequest,
): Promise<NextResponse> => {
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

	try {
		await supabase.auth.getClaims();
	} catch {
		// Anonymous and bootstrapping flows are allowed while auth is still being wired.
	}

	return supabaseResponse;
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
