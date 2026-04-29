import { noseconeOptions, securityMiddleware } from "@repo/security/proxy";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { LOCALE_COOKIE, type Locale } from "@/i18n/routing";
import { resolveLocaleServer } from "@/lib/language-detection";

const securityHeaders = securityMiddleware(noseconeOptions) as unknown as (
	request: NextRequest,
) => NextResponse | Promise<NextResponse>;

const applyLocaleToResponse = (
	request: NextRequest,
	response: NextResponse,
): NextResponse => {
	const resolvedLocale: Locale = resolveLocaleServer({
		cookieHeader: request.headers.get("cookie") ?? undefined,
		acceptLanguage: request.headers.get("accept-language") ?? undefined,
	});

	if (request.cookies.get(LOCALE_COOKIE)?.value !== resolvedLocale) {
		response.cookies.set(LOCALE_COOKIE, resolvedLocale, {
			path: "/",
			sameSite: "lax",
			secure: true,
			maxAge: 60 * 60 * 24 * 365,
		});
	}

	response.headers.set("x-locale", resolvedLocale);
	response.headers.set("x-next-intl-locale", resolvedLocale);
	return response;
};

const copyHeaders = (source: NextResponse, target: NextResponse) => {
	for (const [key, value] of source.headers.entries()) {
		target.headers.set(key, value);
	}
};

const proxy = async (request: NextRequest) => {
	const response = NextResponse.next();
	const securityResponse = await Promise.resolve(securityHeaders(request));

	if (securityResponse?.headers) {
		copyHeaders(securityResponse, response);
	}

	return applyLocaleToResponse(request, response);
};

export const config = {
	matcher: [
		"/((?!_next/static|_next/image|favicon.ico|.*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
	],
};

export default proxy;
