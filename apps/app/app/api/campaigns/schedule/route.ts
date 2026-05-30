import { scheduleCampaign } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const scheduleCampaignSchema = z.object({
	campaignId: z.string().min(1),
	scheduledAt: z.string().min(1),
});

/**
 * POST /api/campaigns/schedule
 * Schedule a campaign for future delivery.
 * - Validates scheduledAt is in the future
 * - Updates campaign status to 'scheduled' and sets send_start_at
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const raw = await request.json().catch(() => ({}));
		const payload = scheduleCampaignSchema.parse(raw);

		// Validate scheduledAt is a valid future date
		const scheduledDate = new Date(payload.scheduledAt);
		if (Number.isNaN(scheduledDate.getTime())) {
			return NextResponse.json(
				{
					error: "invalid_scheduled_at",
					detail: "scheduledAt must be a valid ISO date string",
				},
				{ status: 400 },
			);
		}

		if (scheduledDate.getTime() <= Date.now()) {
			return NextResponse.json(
				{
					error: "scheduled_at_must_be_future",
					detail: "scheduledAt must be in the future",
				},
				{ status: 400 },
			);
		}

		const campaign = await scheduleCampaign(
			payload.campaignId,
			workspaceId,
			payload.scheduledAt,
		);

		return NextResponse.json({ campaign }, { status: 200 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof z.ZodError) {
			return NextResponse.json(
				{ error: "validation_error", issues: error.issues },
				{ status: 400 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{
				error: "campaign_schedule_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
