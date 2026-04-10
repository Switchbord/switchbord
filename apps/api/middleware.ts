import { noseconeOptions, securityMiddleware } from "@repo/security/proxy";
import { type NextRequest, NextResponse } from "next/server";

const PROTECTED_PREFIXES = ["/internal/", "/api/"];

const securityHeaders = securityMiddleware(noseconeOptions);

/**
 * BORD-45: Currently all /internal/* routes are protected by a shared
 * INTERNAL_API_KEY. In single-tenant alpha this is acceptable because
 * workspace scoping is implicit via readSingleWorkspace(). When we move
 * to multi-tenant, this middleware must also validate the caller's
 * workspace membership and enforce operator/admin role requirements
 * per-endpoint.
 *
 * TODO(multi-tenant): Extract workspace ID from request (header or JWT),
 * verify the caller is a member of that workspace, and enforce RBAC
 * (operator/admin) for sensitive operations like replay and settings.
 */
export const middleware = async (request: NextRequest) => {
	// Apply Nosecone security headers to every matched request
	const securityResponse = await Promise.resolve(securityHeaders());

	const { pathname } = request.nextUrl;

	const isProtected = PROTECTED_PREFIXES.some((prefix) =>
		pathname.startsWith(prefix),
	);

	if (!isProtected) {
		// Merge security headers into passthrough response
		const response = NextResponse.next();
		for (const [key, value] of securityResponse.headers.entries()) {
			response.headers.set(key, value);
		}
		return response;
	}

	const apiKey = process.env.INTERNAL_API_KEY;

	if (!apiKey) {
		console.warn(
			"[middleware] INTERNAL_API_KEY is not set - allowing request through (dev mode)",
		);
		const response = NextResponse.next();
		for (const [key, value] of securityResponse.headers.entries()) {
			response.headers.set(key, value);
		}
		return response;
	}

	const authHeader = request.headers.get("authorization");
	const xApiKey = request.headers.get("x-api-key");

	const bearerToken = authHeader?.startsWith("Bearer ")
		? authHeader.slice(7)
		: null;

	const providedKey = bearerToken ?? xApiKey;

	if (!providedKey || providedKey !== apiKey) {
		return NextResponse.json({ error: "unauthorized" }, { status: 401 });
	}

	const response = NextResponse.next();
	for (const [key, value] of securityResponse.headers.entries()) {
		response.headers.set(key, value);
	}
	return response;
};

export const config = {
	matcher: [
		"/internal/:path*",
		"/api/:path*",
		"/webhooks/:path*",
		"/health",
		"/ready",
	],
};
