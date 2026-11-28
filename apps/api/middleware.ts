import { noseconeOptions, securityMiddleware } from "@repo/security/proxy";
import { type NextRequest, NextResponse } from "next/server";

const PROTECTED_PREFIXES = ["/internal/", "/api/", "/widgets/"];

const securityHeaders = securityMiddleware(noseconeOptions);

// BORD-161: CORS allowed origins for the public v1 API.
// Only known origins are permitted to prevent cross-origin abuse.
const CORS_ALLOWED_ORIGINS = new Set([
	"https://app.switchbord.ai",
	"http://localhost:3000",
]);

const CORS_ALLOWED_METHODS = "GET, POST, DELETE, OPTIONS";
const CORS_ALLOWED_HEADERS =
	"Content-Type, Authorization, X-API-Key, X-Workspace-Id, X-Actor-Id, X-Switchbord-Workspace-Id, X-Switchbord-Signature, X-Switchbord-Widget-Origin, X-Switchbord-Direct-Chat, X-Switchbord-Session-Token, Idempotency-Key, X-Idempotency-Key";
const CORS_MAX_AGE = "86400";
const ROUTE_AUTHENTICATED_PREFIXES = [
	"/api/v0/webhooks/incoming/emarsys/custom_external_event",
	"/api/v1beta/contact",
	"/compat/contact",
	"/compat/journey-trigger",
	"/webhooks/v0/rest-trigger",
];
const applyCorsHeaders = (
	response: NextResponse,
	origin: string | null,
	options: { readonly allowDynamicOrigin?: boolean } = {},
): NextResponse => {
	const allowed =
		origin &&
		(CORS_ALLOWED_ORIGINS.has(origin) || options.allowDynamicOrigin === true);
	if (allowed) {
		response.headers.set("Access-Control-Allow-Origin", origin);
		response.headers.set("Vary", "Origin");
	}
	response.headers.set("Access-Control-Allow-Methods", CORS_ALLOWED_METHODS);
	response.headers.set("Access-Control-Allow-Headers", CORS_ALLOWED_HEADERS);
	response.headers.set("Access-Control-Max-Age", CORS_MAX_AGE);
	return response;
};

const hashApiKey = async (value: string) => {
	const encoded = new TextEncoder().encode(value);
	return new Uint8Array(await crypto.subtle.digest("SHA-256", encoded));
};

const hasValidInternalApiKey = async (
	providedKey: string | null,
	expectedKey: string,
) => {
	if (!providedKey) {
		return false;
	}

	const [providedHash, expectedHash] = await Promise.all([
		hashApiKey(providedKey),
		hashApiKey(expectedKey),
	]);

	let difference = providedHash.length ^ expectedHash.length;
	for (let index = 0; index < expectedHash.length; index += 1) {
		difference |= providedHash[index] ^ expectedHash[index];
	}

	return difference === 0;
};

// BORD-1105: Vercel Cron authenticates with `Authorization: Bearer
// <CRON_SECRET>`, not the internal API key. Accept that bearer for the cron
// handlers only; each handler verifies CRON_SECRET again
// (apps/api/lib/cron-auth.ts). Without CRON_SECRET nothing changes.
const CRON_ROUTE_PREFIX = "/api/internal/cron/";

const isVercelCronRequest = async (
	pathname: string,
	bearerToken: string | null,
) => {
	const cronSecret = process.env.CRON_SECRET;
	if (!cronSecret || !pathname.startsWith(CRON_ROUTE_PREFIX)) {
		return false;
	}
	return hasValidInternalApiKey(bearerToken, cronSecret);
};

/**
 * BORD-45: /internal/* (and the other protected prefixes that are not
 * route-authenticated, see below) are guarded only by the shared
 * INTERNAL_API_KEY, or the CRON_SECRET bearer on the cron routes. This
 * middleware does not scope requests to a workspace. Each handler picks its
 * own workspace: most call resolveDefaultWorkspaceId()
 * (apps/api/lib/workspace-resolver.ts, the oldest workspace row), and the
 * internal conversation routes read the `x-workspace-id` header, or the
 * workspace of the `x-user-id` caller. readSingleWorkspace() and
 * DEFAULT_WORKSPACE_SLUG no longer exist (BORD-191). Both headers are
 * caller-supplied, so a holder of INTERNAL_API_KEY can act on any
 * workspace.
 *
 * TODO(multi-tenant): Extract workspace ID from request (header or JWT),
 * verify the caller is a member of that workspace, and enforce RBAC
 * (operator/admin) for sensitive operations like replay and settings.
 */
export const middleware = async (request: NextRequest) => {
	// Apply Nosecone security headers to every matched request
	const securityResponse = await Promise.resolve(securityHeaders());

	const { pathname } = request.nextUrl;
	const origin = request.headers.get("origin");

	// BORD-161/BORD-599: Handle CORS preflight requests for public API and widget surfaces.
	if (
		request.method === "OPTIONS" &&
		(pathname.startsWith("/api/v1") || pathname.startsWith("/widgets/"))
	) {
		const preflightResponse = new NextResponse(null, { status: 204 });
		for (const [key, value] of securityResponse.headers.entries()) {
			preflightResponse.headers.set(key, value);
		}
		return applyCorsHeaders(preflightResponse, origin, {
			allowDynamicOrigin:
				pathname.startsWith("/api/v1/widgets/") ||
				pathname.startsWith("/widgets/"),
		});
	}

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
		// BORD-582: hard-fail in non-dev to prevent insecure bypass
		const isLocalDev =
			process.env.NODE_ENV === "development" ||
			process.env.VERCEL_ENV === "development";

		if (!isLocalDev) {
			return NextResponse.json(
				{ error: "service_misconfigured" },
				{ status: 503 },
			);
		}

		console.warn(
			"[middleware] INTERNAL_API_KEY is not set - allowing request through (dev mode)",
		);
		const response = NextResponse.next();
		for (const [key, value] of securityResponse.headers.entries()) {
			response.headers.set(key, value);
		}
		// Apply CORS for /api/v1 routes even in dev mode
		if (pathname.startsWith("/api/v1") || pathname.startsWith("/widgets/")) {
			return applyCorsHeaders(response, origin, {
				allowDynamicOrigin:
					pathname.startsWith("/api/v1/widgets/") ||
					pathname.startsWith("/widgets/"),
			});
		}
		return response;
	}

	const authHeader = request.headers.get("authorization");
	const xApiKey = request.headers.get("x-api-key");

	const bearerToken = authHeader?.startsWith("Bearer ")
		? authHeader.slice(7)
		: null;

	const providedKey = bearerToken ?? xApiKey;

	// /api/v1/*, /widgets/*, and explicitly listed compatibility webhook routes
	// use route-level authorization instead of the shared internal API key.
	if (
		pathname.startsWith("/api/v1") ||
		pathname.startsWith("/widgets/") ||
		ROUTE_AUTHENTICATED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
	) {
		const response = NextResponse.next();
		for (const [key, value] of securityResponse.headers.entries()) {
			response.headers.set(key, value);
		}
		return applyCorsHeaders(response, origin, {
			allowDynamicOrigin:
				pathname.startsWith("/api/v1/widgets/") ||
				pathname.startsWith("/widgets/"),
		});
	}

	if (!(await hasValidInternalApiKey(providedKey, apiKey))) {
		if (!(await isVercelCronRequest(pathname, bearerToken))) {
			return NextResponse.json({ error: "unauthorized" }, { status: 401 });
		}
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
