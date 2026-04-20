import { mergeProxyResponses, updateSession } from "@repo/auth/proxy";
import {
	noseconeOptions,
	noseconeOptionsWithToolbar,
	securityMiddleware,
} from "@repo/security/proxy";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "./env";

/**
 * Next.js instance mismatch: @repo/auth and @repo/security resolve their own
 * copy of `next` (caused by @sentry/nextjs creating a separate node_modules
 * tree). The resulting NextResponse/NextURL types are structurally identical
 * but have private symbols ([INTERNALS], [Internal]) that differ, making TS
 * reject them. We cast through `unknown` at the boundary to bridge this.
 */
type AnyNextResponse = NextResponse<unknown>;

const securityHeaders = env.FLAGS_SECRET
	? securityMiddleware(noseconeOptionsWithToolbar)
	: securityMiddleware(noseconeOptions);

const protectedPrefixes = [
	"/",
	"/inbox",
	"/contacts",
	"/templates",
	"/campaigns",
	"/journeys",
	"/operations",
	"/runtime",
	"/setup",
	"/welcome",
	"/settings",
	"/pending-access",
	"/create-workspace",
] as const;

const publicPrefixes = ["/sign-in", "/sign-up"] as const;

const matchesPrefix = (pathname: string, prefixes: readonly string[]) =>
	prefixes.some((prefix) =>
		prefix === "/" ? pathname === "/" : pathname.startsWith(prefix),
	);

const withAuthCookies = (baseResponse: AnyNextResponse, redirectUrl: URL) => {
	const redirectResponse = NextResponse.redirect(redirectUrl);

	for (const cookie of baseResponse.cookies.getAll()) {
		redirectResponse.cookies.set(cookie);
	}

	return redirectResponse;
};

const proxy = async (request: NextRequest) => {
	const { response: authResponse, userId } = await updateSession(
		request as unknown as Parameters<typeof updateSession>[0],
	);
	const securityResponse = await Promise.resolve(securityHeaders());
	const pathname = request.nextUrl.pathname;

	if (!userId && matchesPrefix(pathname, protectedPrefixes)) {
		const signInUrl = request.nextUrl.clone();
		signInUrl.pathname = "/sign-in";
		signInUrl.searchParams.set("next", pathname);
		return mergeProxyResponses(
			withAuthCookies(
				authResponse as unknown as AnyNextResponse,
				signInUrl,
			) as unknown as Parameters<typeof mergeProxyResponses>[0],
			securityResponse as unknown as Parameters<typeof mergeProxyResponses>[1],
		) as unknown as NextResponse;
	}

	if (userId && matchesPrefix(pathname, publicPrefixes)) {
		const inboxUrl = request.nextUrl.clone();
		inboxUrl.pathname = "/";
		inboxUrl.searchParams.delete("next");
		return mergeProxyResponses(
			withAuthCookies(
				authResponse as unknown as AnyNextResponse,
				inboxUrl,
			) as unknown as Parameters<typeof mergeProxyResponses>[0],
			securityResponse as unknown as Parameters<typeof mergeProxyResponses>[1],
		) as unknown as NextResponse;
	}

	return mergeProxyResponses(
		authResponse as unknown as Parameters<typeof mergeProxyResponses>[0],
		securityResponse as unknown as Parameters<typeof mergeProxyResponses>[1],
	) as unknown as NextResponse;
};

export default proxy;

export const config = {
	matcher: [
		// Skip Next.js internals and all static files, unless found in search params
		"/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
		// Always run for API routes
		"/(api|trpc)(.*)",
	],
};
