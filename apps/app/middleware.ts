import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

// BORD-156: Edge middleware — validates Supabase session for all protected routes.
// Workspace resolution is intentionally deferred to route handlers (too slow at edge).

const PUBLIC_PATHS = [
	"/sign-in",
	"/sign-up",
	"/auth",
	"/api/auth",
	"/_next",
	"/favicon",
	"/icon",
	"/apple-icon",
	"/switchbord_", // public assets
];

export async function middleware(request: NextRequest) {
	const { pathname } = request.nextUrl;

	// Allow public paths through without auth check
	if (PUBLIC_PATHS.some((p) => pathname.startsWith(p))) {
		return NextResponse.next();
	}

	// Build a response we can attach refreshed auth cookies to
	const response = NextResponse.next({
		request: { headers: request.headers },
	});

	const supabase = createServerClient(
		process.env.NEXT_PUBLIC_SUPABASE_URL!,
		process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
		{
			cookies: {
				getAll: () => request.cookies.getAll(),
				setAll: (cookies) => {
					for (const { name, value, options } of cookies) {
						response.cookies.set(name, value, options);
					}
				},
			},
		},
	);

	// getUser() validates the JWT with the Supabase server (safe against spoofing)
	const {
		data: { user },
	} = await supabase.auth.getUser();

	// Redirect unauthenticated users to sign-in (API routes return 401 at the handler level)
	if (!user && !pathname.startsWith("/api/")) {
		return NextResponse.redirect(new URL("/sign-in", request.url));
	}

	return response;
}

export const config = {
	matcher: [
		// Skip Next.js internals and static assets; match everything else
		"/((?!_next/static|_next/image|favicon.ico|.*\\.png|.*\\.jpg|.*\\.svg).*)",
	],
};
