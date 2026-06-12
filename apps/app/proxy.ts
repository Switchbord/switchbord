import { mergeProxyResponses, updateSession } from "@repo/auth/proxy";
import {
	noseconeOptions as baseNoseconeOptions,
	noseconeOptionsWithToolbar as baseNoseconeOptionsWithToolbar,
	securityMiddleware,
} from "@repo/security/proxy";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { LOCALE_COOKIE, type Locale, locales } from "@/i18n/routing";
import { resolveLocaleServer } from "@/lib/language-detection";
import { env } from "./env";

// Override COEP to 'credentialless' so cross-origin images (e.g. workspace
// logos served from the MinIO/Railway bucket) are not blocked by the browser.
// 'credentialless' still protects against Spectre attacks while allowing
// cross-origin images/media loaded without credentials.
const noseconeOptions = {
	...baseNoseconeOptions,
	crossOriginEmbedderPolicy: { policy: "credentialless" as const },
};

const noseconeOptionsWithToolbar = {
	...baseNoseconeOptionsWithToolbar,
	crossOriginEmbedderPolicy: { policy: "credentialless" as const },
};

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
	"/agents",
	"/workflows",
	"/insights",
	"/utilities",
	"/user",
	"/pending-access",
	"/create-workspace",
] as const;

const publicPrefixes = ["/sign-in", "/sign-up"] as const;

const matchesPrefix = (pathname: string, prefixes: readonly string[]) =>
	prefixes.some((prefix) =>
		prefix === "/"
			? pathname === "/"
			: pathname === prefix || pathname.startsWith(`${prefix}/`),
	);

const FORWARDED_AUTH_HEADERS = [
	"x-auth-degraded",
	"x-auth-degraded-reason",
] as const;

const withAuthCookies = (
	request: NextRequest,
	baseResponse: AnyNextResponse,
	redirectUrl: URL,
) => {
	const redirectResponse = NextResponse.redirect(redirectUrl);

	for (const cookie of baseResponse.cookies.getAll()) {
		redirectResponse.cookies.set(cookie);
	}

	// Forward observability headers (e.g. degraded-auth markers) so a redirect
	// path is still visible in edge / log sinks.
	for (const headerName of FORWARDED_AUTH_HEADERS) {
		const headerValue = baseResponse.headers.get(headerName);
		if (headerValue !== null) {
			redirectResponse.headers.set(headerName, headerValue);
		}
	}

	return applyLocaleToResponse(request, redirectResponse);
};

const proxy = async (request: NextRequest) => {
	const securityResponse = await Promise.resolve(securityHeaders());
	const pathname = request.nextUrl.pathname;
	const isProtectedPath = matchesPrefix(pathname, protectedPrefixes);
	const isPublicPath = matchesPrefix(pathname, publicPrefixes);

	if (!isProtectedPath && !isPublicPath) {
		const response = NextResponse.next({ request });
		return applyLocaleToResponse(
			request,
			mergeProxyResponses(
				response as unknown as Parameters<typeof mergeProxyResponses>[0],
				securityResponse as unknown as Parameters<
					typeof mergeProxyResponses
				>[1],
			) as unknown as NextResponse,
		);
	}

	const { response: authResponse, userId } = await updateSession(
		request as unknown as Parameters<typeof updateSession>[0],
	);

	if (!userId && isProtectedPath) {
		const signInUrl = request.nextUrl.clone();
		signInUrl.pathname = "/sign-in";
		signInUrl.searchParams.set("next", pathname);
		return mergeProxyResponses(
			withAuthCookies(
				request,
				authResponse as unknown as AnyNextResponse,
				signInUrl,
			) as unknown as Parameters<typeof mergeProxyResponses>[0],
			securityResponse as unknown as Parameters<typeof mergeProxyResponses>[1],
		) as unknown as NextResponse;
	}

	if (userId && isPublicPath) {
		const inboxUrl = request.nextUrl.clone();
		inboxUrl.pathname = "/";
		inboxUrl.searchParams.delete("next");
		return mergeProxyResponses(
			withAuthCookies(
				request,
				authResponse as unknown as AnyNextResponse,
				inboxUrl,
			) as unknown as Parameters<typeof mergeProxyResponses>[0],
			securityResponse as unknown as Parameters<typeof mergeProxyResponses>[1],
		) as unknown as NextResponse;
	}

	const merged = mergeProxyResponses(
		authResponse as unknown as Parameters<typeof mergeProxyResponses>[0],
		securityResponse as unknown as Parameters<typeof mergeProxyResponses>[1],
	) as unknown as NextResponse;

	return applyLocaleToResponse(request, merged);
};

// ---------------------------------------------------------------------------
// Locale helpers (merged from middleware.ts — proxy.ts is the single edge fn)
// ---------------------------------------------------------------------------

function applyLocaleToResponse(
	request: NextRequest,
	response: NextResponse,
): NextResponse {
	const resolvedLocale: Locale = resolveLocaleServer({
		cookieHeader: request.headers.get("cookie") ?? undefined,
		acceptLanguage: request.headers.get("accept-language") ?? undefined,
	});
	const existingCookie = request.cookies.get(LOCALE_COOKIE)?.value;
	const normalized = existingCookie?.split("-")[0].toLowerCase();
	const mismatch =
		normalized !== resolvedLocale &&
		!(locales.includes(normalized as Locale) && normalized !== resolvedLocale
			? false
			: normalized === resolvedLocale);

	if (!existingCookie || mismatch) {
		response.cookies.set(LOCALE_COOKIE, resolvedLocale, {
			path: "/",
			sameSite: "lax",
			secure: true,
			maxAge: 60 * 60 * 24 * 365,
		});
	}
	response.headers.set("x-locale", resolvedLocale);
	// next-intl reads this header via getRequestLocale() in getRequestConfig
	response.headers.set("x-next-intl-locale", resolvedLocale);
	return response;
}

export default proxy;

export const config = {
	matcher: [
		// Skip Next.js internals and all static files, unless found in search params
		"/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
		// Always run for API routes
		"/(api|trpc)(.*)",
	],
};
