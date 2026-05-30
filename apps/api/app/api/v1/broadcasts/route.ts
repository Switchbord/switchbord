import { createCampaign, listCampaigns, validateApiKey } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { secureApiWithWorkspaceLimit, securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";
import { z } from "zod";

const extractBearerToken = (request: Request): string | null => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.slice(7);
};

const createBroadcastSchema = z.object({
	name: z.string().min(1),
	channel_id: z.string().min(1).optional(),
	template_id: z.string().optional().nullable(),
	audience: z.string().optional(),
	send_start_at: z.string().optional().nullable(),
});

/**
 * GET /api/v1/broadcasts
 * List all broadcast campaigns in the workspace.
 * Requires a valid API key with 'data_read' scope.
 */
export const GET = async (request: Request) => {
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

		const broadcasts = await listCampaigns(caller.workspaceId);

		return NextResponse.json({ data: broadcasts });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};

/**
 * POST /api/v1/broadcasts
 * Create a new broadcast campaign.
 * Requires a valid API key with 'data_write' scope.
 */
export const POST = async (request: Request) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	const token = extractBearerToken(request);
	if (!token) {
		return NextResponse.json(
			{ error: "missing_authorization" },
			{ status: 401 },
		);
	}

	let caller: Awaited<ReturnType<typeof validateApiKey>>;
	try {
		caller = await validateApiKey(token);
	} catch (error) {
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
	if (!caller || caller.scope !== "data_write") {
		return NextResponse.json(
			{ error: "invalid_or_insufficient_key" },
			{ status: 403 },
		);
	}

	try {
		await secureApiWithWorkspaceLimit(request, caller.workspaceId, {
			requestsPerMinute: 20,
		});
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Workspace rate limit exceeded";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const body = await request.json();
		const parsed = createBroadcastSchema.safeParse(body);
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_request", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		const { name, channel_id, template_id, audience, send_start_at } =
			parsed.data;

		const broadcast = await createCampaign({
			workspaceId: caller.workspaceId,
			name,
			channelId: channel_id,
			templateId: template_id,
			audience,
			sendStartAt: send_start_at,
		});

		return NextResponse.json({ data: broadcast }, { status: 201 });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
