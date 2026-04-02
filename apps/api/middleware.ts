import { type NextRequest, NextResponse } from "next/server";

const PROTECTED_PREFIXES = ["/internal/", "/api/"];

export const middleware = (request: NextRequest) => {
	const { pathname } = request.nextUrl;

	const isProtected = PROTECTED_PREFIXES.some((prefix) =>
		pathname.startsWith(prefix),
	);

	if (!isProtected) {
		return NextResponse.next();
	}

	const apiKey = process.env.INTERNAL_API_KEY;

	if (!apiKey) {
		console.warn(
			"[middleware] INTERNAL_API_KEY is not set - allowing request through (dev mode)",
		);
		return NextResponse.next();
	}

	const authHeader = request.headers.get("authorization");
	const xApiKey = request.headers.get("x-api-key");

	const bearerToken =
		authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;

	const providedKey = bearerToken ?? xApiKey;

	if (!providedKey || providedKey !== apiKey) {
		return NextResponse.json(
			{ error: "unauthorized" },
			{ status: 401 },
		);
	}

	return NextResponse.next();
};

export const config = {
	matcher: ["/internal/:path*", "/api/:path*"],
};
