import { launchCampaign } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCampaignLaunchAccess } from "@/lib/settings-auth";

const launchConfirmationSchema = z.object({
	confirm: z.literal("LAUNCH"),
	acknowledgedRecipientCount: z.number().int().positive(),
});

export const POST = async (
	request: Request,
	{ params }: { params: Promise<{ campaignId: string }> },
) => {
	try {
		const { workspaceId } = await requireCampaignLaunchAccess();
		const { campaignId } = await params;
		const raw = await request.json().catch(() => ({}));
		const payload = launchConfirmationSchema.parse(raw);

		const campaign = await launchCampaign(campaignId, workspaceId, {
			expectedQueuedRecipientCount: payload.acknowledgedRecipientCount,
		});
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
				error: "campaign_launch_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
