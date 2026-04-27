import { createCampaign, launchCampaign } from "@repo/database";
import { campaignMetadataV1Schema } from "@repo/domain";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const createCampaignSchema = z
	.object({
		name: z.string().min(1).max(200),
		templateId: z.string().optional().nullable(),
		audience: z.string().optional(),
		scheduledAt: z.string().datetime({ offset: true }).optional().nullable(),
	})
	.extend(campaignMetadataV1Schema.shape);

/**
 * POST /api/campaigns
 * Create a new broadcast campaign. Optionally schedule it for the future.
 * workspaceId is resolved from the authenticated session.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const raw = await request.json().catch(() => ({}));
		const payload = createCampaignSchema.parse(raw);

		const metadata = campaignMetadataV1Schema.parse({
			audienceDefinition: payload.audienceDefinition,
			templateBinding: payload.templateBinding,
			responseRoutes: payload.responseRoutes,
			launchSafety: payload.launchSafety,
		});
		const hasMetadata = Object.values(metadata).some(
			(value) => value !== undefined,
		);

		const campaign = await createCampaign({
			workspaceId,
			name: payload.name,
			templateId: payload.templateId ?? null,
			audience: payload.audience ?? "all",
			sendStartAt: payload.scheduledAt ?? null,
			metadata: hasMetadata ? metadata : undefined,
		});

		// Preserve legacy behaviour for simple campaign payloads. Campaigns v1
		// metadata represents a configured draft that must be materialized and
		// preflighted by later launch orchestration before dispatch.
		if (!payload.scheduledAt && !hasMetadata) {
			await launchCampaign(campaign.id, workspaceId);
		}

		return NextResponse.json({ campaign }, { status: 201 });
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
		return NextResponse.json(
			{
				error: "campaign_create_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
