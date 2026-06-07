import { materializeCampaignRecipients } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const POST = async (
	_request: Request,
	{ params }: { params: Promise<{ campaignId: string }> },
): Promise<NextResponse> => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { campaignId } = await params;
		const materialization = await materializeCampaignRecipients(
			campaignId,
			workspaceId,
		);

		return NextResponse.json({ materialization }, { status: 200 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{
				error: "campaign_materialize_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
