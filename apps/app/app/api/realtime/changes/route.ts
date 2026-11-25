/**
 * GET /api/realtime/changes?after=<seq>&limit=<1..500> — realtime catch-up
 * (BORD-1102, ADR RT §4.4). The workspace always comes from the verified
 * session and the server-side membership check, never from the request.
 *
 * 404 while REALTIME_BACKEND is `supabase` (the default) · 401 no session ·
 * 403 no active workspace · 400 bad params · 410 {error: "cursor_expired",
 * headSeq} when changes after `after` are no longer retained · 200
 * RealtimeCatchUpResponse. Every response is `Cache-Control: no-store`.
 */
import {
	isRealtimeRelayEnabled,
	parseRealtimeCatchUpQuery,
	readRealtimeChangesSince,
} from "@repo/database";
import { NextResponse } from "next/server";
import { getRequestAuth, getRequestOperatorAccess } from "@/lib/request-scope";

export const dynamic = "force-dynamic";

const json = (body: unknown, status: number) =>
	NextResponse.json(body, {
		status,
		headers: { "Cache-Control": "no-store" },
	});

export const GET = async (request: Request): Promise<Response> => {
	if (!isRealtimeRelayEnabled()) return json({ error: "not_found" }, 404);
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
		const query = parseRealtimeCatchUpQuery(new URL(request.url).searchParams);
		if (!query.ok) return json({ error: query.error }, 400);
		const outcome = await readRealtimeChangesSince({
			workspaceId: access.workspace.id,
			after: query.after,
			limit: query.limit,
		});
		if (outcome.kind === "expired") {
			return json({ error: "cursor_expired", headSeq: outcome.headSeq }, 410);
		}
		if (outcome.kind === "error") {
			return json({ error: "realtime_unavailable" }, 500);
		}
		return json(outcome.body, 200);
	} catch (error) {
		console.error("[realtime-changes] request failed", {
			error: error instanceof Error ? error.name : "unknown",
		});
		return json({ error: "realtime_unavailable" }, 500);
	}
};
