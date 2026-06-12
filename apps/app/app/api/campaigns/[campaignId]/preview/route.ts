import { previewCampaignMaterialization } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const previewQuerySchema = z.object({
	sampleLimit: z.coerce.number().int().min(0).max(25).optional(),
});

export const POST = async (
	request: Request,
	{ params }: { params: Promise<{ campaignId: string }> },
): Promise<NextResponse> => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { campaignId } = await params;
		const url = new URL(request.url);
		const query = previewQuerySchema.parse({
			sampleLimit: url.searchParams.get("sampleLimit") ?? undefined,
		});

		const preview = await previewCampaignMaterialization(
			campaignId,
			workspaceId,
			query,
		);

		return NextResponse.json({ preview }, { status: 200 });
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
				error: "campaign_preview_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
