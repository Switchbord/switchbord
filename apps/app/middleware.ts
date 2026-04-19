import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { LOCALE_COOKIE, defaultLocale, locales, type Locale } from "@/i18n/routing";
import { resolveLocaleServer } from "@/lib/language-detection";

// ---------------------------------------------------------------------------
// Matcher — skip static assets, API routes, and internal Next.js paths
// ---------------------------------------------------------------------------

export const config = {
	matcher: [
		"/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
	],
};

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

export function middleware(request: NextRequest) {
	const { pathname } = request.nextUrl;

	// Skip locale detection for unauthenticated routes
	if (pathname.startsWith("/sign-in") || pathname.startsWith("/sign-up")) {
		return NextResponse.next();
	}

	// Resolve the best locale from cookie > Accept-Language > default
	const resolvedLocale: Locale = resolveLocaleServer({
		cookieHeader: request.headers.get("cookie") ?? undefined,
		acceptLanguage: request.headers.get("accept-language") ?? undefined,
	});

	// If the cookie doesn't already store the resolved locale, set it
	const existingCookie = request.cookies.get(LOCALE_COOKIE)?.value;
	const response = NextResponse.next();

	if (!existingCookie || existingLocaleMismatch(existingCookie, resolvedLocale)) {
		response.cookies.set(LOCALE_COOKIE, resolvedLocale, {
			path: "/",
			sameSite: "lax",
			secure: true,
			maxAge: 60 * 60 * 24 * 365, // 1 year
		});
	}

	// Expose the resolved locale as a request header so that
	// next-intl's getRequestConfig can read it.
	response.headers.set("x-locale", resolvedLocale);

	return response;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function existingLocaleMismatch(cookieValue: string, resolved: Locale): boolean {
	const normalized = cookieValue.split("-")[0].toLowerCase();
	return normalized !== resolved && locales.includes(normalized as Locale)
		? false // cookie already has a valid locale — respect it
		: normalized !== resolved;
}
