import { createAdminClient, getMetaCampaignComparison } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

const parseIntegerParam = (value: string | null, fallback: number) => {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) ? parsed : fallback;
};

// BORD-851: Meta campaign comparison. Lists the workspace's Meta ad-account
// campaigns and LEFT-joins them against enriched conversation_attributions.
export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireOperationsAccess();
		const { searchParams } = new URL(request.url);

		const channel = searchParams.get("channel");
		const from = searchParams.get("from");
		const to = searchParams.get("to");
		const sinceDays = Math.round(
			clamp(parseIntegerParam(searchParams.get("days"), 30), 1, 365),
		);

		// "all" is the explicit sentinel for no channel filter.
		const channelId = channel && channel !== "all" ? channel : undefined;

		const admin = createAdminClient();
		const result = await getMetaCampaignComparison(admin, workspaceId, {
			channelId,
			fromIso: from
				? new Date(`${from}T00:00:00.000Z`).toISOString()
				: undefined,
			toIso: to ? new Date(`${to}T23:59:59.999Z`).toISOString() : undefined,
			sinceDays,
		});

		return NextResponse.json(result);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[insights-meta-campaigns] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "meta_campaign_comparison_failed" },
			{ status: 500 },
		);
	}
};
