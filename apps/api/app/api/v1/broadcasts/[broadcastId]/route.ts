import {
	getCampaignById,
	launchCampaign,
	pauseCampaign,
	validateApiKey,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";
import { z } from "zod";

const extractBearerToken = (request: Request): string | null => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.slice(7);
};

const patchBroadcastSchema = z.object({
	action: z.enum(["launch", "pause"]),
});

interface RouteContext {
	readonly params: Promise<{
		readonly broadcastId: string;
	}>;
}

/**
 * GET /api/v1/broadcasts/[broadcastId]
 * Get a single broadcast campaign.
 * Requires a valid API key with 'data_read' scope.
 */
export const GET = async (request: Request, context: RouteContext) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const token = extractBearerToken(request);
		if (!token) {
			return NextResponse.json(
				{ error: "missing_authorization" },
				{ status: 401 },
			);
		}

		const caller = await validateApiKey(token);
		if (!caller || caller.scope !== "data_read") {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}

		const { broadcastId } = await context.params;
		const broadcast = await getCampaignById(broadcastId, caller.workspaceId);

		if (!broadcast) {
			return NextResponse.json(
				{ error: "broadcast_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ data: broadcast });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};

/**
 * PATCH /api/v1/broadcasts/[broadcastId]
 * Launch or pause a broadcast campaign.
 * Body: { action: "launch" | "pause" }
 * Requires a valid API key with 'data_write' scope.
 */
export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const token = extractBearerToken(request);
		if (!token) {
			return NextResponse.json(
				{ error: "missing_authorization" },
				{ status: 401 },
			);
		}

		const caller = await validateApiKey(token);
		if (!caller || caller.scope !== "data_write") {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}

		const body = await request.json();
		const parsed = patchBroadcastSchema.safeParse(body);
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_request", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		const { broadcastId } = await context.params;
		const { action } = parsed.data;

		const broadcast =
			action === "launch"
				? await launchCampaign(broadcastId, caller.workspaceId)
				: await pauseCampaign(broadcastId, caller.workspaceId);

		return NextResponse.json({ data: broadcast });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
