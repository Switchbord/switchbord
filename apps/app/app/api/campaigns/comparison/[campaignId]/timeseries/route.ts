import { getCampaignTimeSeries } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

/**
 * GET /api/campaigns/comparison/[campaignId]/timeseries
 * Returns daily metrics for a single campaign over its lifetime.
 */
export const GET = async (
	_request: Request,
	{ params }: { params: Promise<{ campaignId: string }> },
) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { campaignId } = await params;

		const points = await getCampaignTimeSeries(workspaceId, campaignId);

		return NextResponse.json({ points });
	} catch (error) {
		if (
			error instanceof Error &&
			(error.message === "unauthenticated" || error.message === "forbidden")
		) {
			return NextResponse.json(
				{ error: error.message },
				{ status: error.message === "unauthenticated" ? 401 : 403 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{
				error: "campaign_timeseries_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
