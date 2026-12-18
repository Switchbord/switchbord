import { updateCampaignSettings } from "@repo/database";
import {
	campaignButtonReplyAutomationSchema,
	campaignResponderAutomationSchema,
} from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const patchCampaignSchema = z.object({
	autoArchiveAfterHours: z.number().int().min(1).max(720).nullable().optional(),
	responderAutomation: campaignResponderAutomationSchema.nullable().optional(),
	buttonReplyAutomation: campaignButtonReplyAutomationSchema
		.nullable()
		.optional(),
});

/**
 * PATCH /api/campaigns/[campaignId]
 * Update mutable campaign settings (e.g. auto_archive_after_hours).
 */
export const PATCH = async (
	request: Request,
	{ params }: { params: Promise<{ campaignId: string }> },
) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { campaignId } = await params;
		const raw = await request.json().catch(() => ({}));
		const payload = patchCampaignSchema.parse(raw);

		const campaign = await updateCampaignSettings({
			workspaceId,
			campaignId,
			autoArchiveAfterHours: payload.autoArchiveAfterHours,
			responderAutomation: payload.responderAutomation,
			buttonReplyAutomation: payload.buttonReplyAutomation,
		});

		return NextResponse.json({ campaign }, { status: 200 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			error.message === "campaign_settings_conflict"
		) {
			return NextResponse.json({ error: error.message }, { status: 409 });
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
				error: "campaign_update_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
