/**
 * POST /api/realtime/ticket — 15-minute AppSync subscribe ticket for exactly
 * the caller's workspace channel (BORD-1102, ADR RT §4.4/§4.5). The workspace
 * comes from the verified session and the server-side membership check, never
 * from the request; the ticket's `sub` is the session user id (C1).
 *
 * 404 while REALTIME_BACKEND is `supabase` (the default) · 403 cross-site ·
 * 401 no session · 403 no active workspace · 503 {error:
 * "realtime_unconfigured"} when the signing key or the AppSync domains are
 * missing/invalid · 200 RealtimeTicketResponse. `Cache-Control: no-store`.
 * The ticket is a response body by design (single channel, 15 min) and is
 * never logged.
 */
import { isRealtimeRelayEnabled, issueRealtimeTicket } from "@repo/database";
import { NextResponse } from "next/server";
import { getRequestAuth, getRequestOperatorAccess } from "@/lib/request-scope";

export const dynamic = "force-dynamic";

const json = (body: unknown, status: number) =>
	NextResponse.json(body, {
		status,
		headers: { "Cache-Control": "no-store" },
	});

/**
 * Same-origin only: a present `Origin` must equal this request's origin;
 * without one, `Sec-Fetch-Site` must be `same-origin`.
 */
const isSameOriginRequest = (request: Request): boolean => {
	const origin = request.headers.get("origin");
	if (origin !== null) return origin === new URL(request.url).origin;
	return request.headers.get("sec-fetch-site") === "same-origin";
};

export const POST = async (request: Request): Promise<Response> => {
	if (!isRealtimeRelayEnabled()) return json({ error: "not_found" }, 404);
	if (!isSameOriginRequest(request)) return json({ error: "cross_site" }, 403);
	try {
		const authState = await getRequestAuth();
		if (!authState.userId) return json({ error: "unauthenticated" }, 401);
		const access = await getRequestOperatorAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
			request,
		});
		if (access.status !== "active" || !access.workspace) {
			return json({ error: "forbidden" }, 403);
		}
		const issued = await issueRealtimeTicket({
			uid: authState.userId,
			workspaceId: access.workspace.id,
		});
		if (issued.kind === "unconfigured") {
			return json({ error: "realtime_unconfigured" }, 503);
		}
		if (issued.kind === "error") {
			return json({ error: "realtime_unavailable" }, 500);
		}
		return json(issued.response, 200);
	} catch (error) {
		console.error("[realtime-ticket] request failed", {
			error: error instanceof Error ? error.name : "unknown",
		});
		return json({ error: "realtime_unavailable" }, 500);
	}
};
