import { scheduleCampaign, validateApiKey } from "@repo/database";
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

const scheduleCampaignSchema = z.object({
	sendAt: z.string().min(1),
});

interface RouteContext {
	readonly params: Promise<{
		readonly id: string;
	}>;
}

/**
 * POST /api/campaigns/[id]/schedule
 * Schedule a campaign for future delivery.
 * Body: { sendAt: string (ISO date) }
 * Requires a valid API key with 'data_write' scope (workspace admin/operator).
 */
export const POST = async (request: Request, context: RouteContext) => {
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
		if (
			!caller ||
			(caller.scope !== "data_write" && caller.scope !== "management")
		) {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}

		const body = await request.json();
		const parsed = scheduleCampaignSchema.safeParse(body);
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_request", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		// Validate that sendAt is a valid future date
		const sendDate = new Date(parsed.data.sendAt);
		if (Number.isNaN(sendDate.getTime())) {
			return NextResponse.json(
				{
					error: "invalid_send_at",
					message: "sendAt must be a valid ISO date string",
				},
				{ status: 400 },
			);
		}

		const { id } = await context.params;
		const campaign = await scheduleCampaign(
			id,
			caller.workspaceId,
			parsed.data.sendAt,
		);

		return NextResponse.json({ data: campaign });
	} catch (error) {
		const message = error instanceof Error ? error.message : "internal_error";
		const status =
			message.includes("not found") || message.includes("expected") ? 409 : 500;
		return NextResponse.json({ error: message }, { status });
	}
};
