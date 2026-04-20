import { NextResponse } from "next/server";
import { pingBetterStackHeartbeat } from "@/lib/better-stack";

/**
 * Health check endpoint.
 * Returns app health status and optionally pings Better Stack heartbeat.
 *
 * GET /api/health - basic liveness check
 * GET /api/health?heartbeat=true - also pings Better Stack heartbeat
 */
export const GET = async (request: Request): Promise<NextResponse> => {
	const url = new URL(request.url);
	const shouldPingHeartbeat = url.searchParams.get("heartbeat") === "true";

	const health: {
		status: string;
		timestamp: string;
		heartbeat?: { ok: boolean; error?: string };
	} = {
		status: "ok",
		timestamp: new Date().toISOString(),
	};

	if (shouldPingHeartbeat) {
		const result = await pingBetterStackHeartbeat();
		health.heartbeat = {
			ok: result.ok,
			error: result.error,
		};
	}

	return NextResponse.json(health);
};
