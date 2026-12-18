import { listCampaignCatalog } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

const headers = { "Cache-Control": "private, no-store" };

export const GET = async () => {
	try {
		const { workspaceId } = await requireSettingsAccess({
			existingMembershipOnly: true,
			preloadAppShell: false,
		});
		const senders = await listCampaignCatalog(workspaceId);
		return NextResponse.json({ senders }, { headers });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json(
				{ error: "unauthenticated" },
				{ status: 401, headers },
			);
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json(
				{ error: "forbidden" },
				{ status: 403, headers },
			);
		}
		captureException(error);
		return NextResponse.json(
			{ error: "campaign_catalog_failed" },
			{ status: 500, headers },
		);
	}
};
