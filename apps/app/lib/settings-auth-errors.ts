import { NextResponse } from "next/server";

/**
 * BORD-1130: the `@/lib/settings-auth` require* helpers throw
 * `Error("unauthenticated")` (no session) or `Error("forbidden")` (no active
 * membership, or a role without the feature). Those are expected outcomes, so
 * a route catch returns this response first, before `captureException`:
 * 401/403 instead of a 500, and no Sentry noise. Any other error returns
 * null and the caller keeps its own response body and reporting.
 *
 * Kept out of settings-auth.ts so route tests that mock `@/lib/settings-auth`
 * with a partial factory still exercise the real mapping.
 */
export const settingsAuthErrorResponse = (
	error: unknown,
): NextResponse | null => {
	if (!(error instanceof Error)) return null;
	if (error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};
