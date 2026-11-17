import { createCampaign } from "@repo/database";
import { campaignMetadataV1Schema } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import type { TemplateComponent } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { verifyWorkspaceImageHeaderLinks } from "@/lib/template-image-header-verification";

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

		// BORD-622: campaign-sent IMAGE-header templates must reference a
		// workspace-owned asset (workspace-assets / workspace-attachments) with a
		// JPEG/PNG MIME — same gate the inbox send route applies.
		const runtimeComponents = payload.templateBinding?.runtimeComponents as
			| readonly TemplateComponent[]
			| undefined;
		await verifyWorkspaceImageHeaderLinks({
			workspaceId,
			components: runtimeComponents,
			appOrigin: new URL(request.url).origin,
		});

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
		if (
			error instanceof Error &&
			error.message === "image_header_asset_not_found"
		) {
			return NextResponse.json(
				{
					error: "image_header_asset_not_found",
					hint: "Choose an image from this workspace's asset library before launching the campaign.",
				},
				{ status: 400 },
			);
		}
		if (
			error instanceof Error &&
			error.message === "unsupported_image_header_mime"
		) {
			return NextResponse.json(
				{
					error: "unsupported_image_header_mime",
					hint: "WhatsApp template header images must be JPEG or PNG.",
				},
				{ status: 400 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{
				error: "campaign_create_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
