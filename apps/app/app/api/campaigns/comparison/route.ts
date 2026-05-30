import type { CampaignComparisonSortKey } from "@repo/database";
import { getCampaignComparisonV2 } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

/**
 * GET /api/campaigns/comparison
 * Returns campaign comparison metrics. Optionally filter by campaign IDs
 * and sort by a specific metric.
 */
export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const url = new URL(request.url);
		const campaignIdsParam = url.searchParams.get("ids");
		const sortBy = url.searchParams.get("sortBy") ?? "replyRate";

		const validSortKeys: readonly CampaignComparisonSortKey[] = [
			"replyRate",
			"deliveryRate",
			"readRate",
			"failureRate",
			"totalSent",
			"totalDelivered",
			"totalRead",
			"totalReplied",
		];

		const campaignIds = campaignIdsParam
			? campaignIdsParam.split(",").filter(Boolean)
			: undefined;

		const effectiveSortBy = validSortKeys.includes(
			sortBy as CampaignComparisonSortKey,
		)
			? (sortBy as CampaignComparisonSortKey)
			: "replyRate";

		const rows = await getCampaignComparisonV2(
			workspaceId,
			campaignIds,
			effectiveSortBy,
		);

		return NextResponse.json({ rows });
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
				error: "campaign_comparison_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
