import { createAdminClient } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";
import { readCampaignRunHealth } from "./read-health";

const headers = { "Cache-Control": "private, no-store" };

export const GET = async (
	_request: Request,
	{ params }: { params: Promise<{ campaignId: string }> },
) => {
	try {
		const { workspaceId } = await requireSettingsAccess({
			existingMembershipOnly: true,
			preloadAppShell: false,
		});
		const { campaignId } = await params;
		if (!z.uuid().safeParse(campaignId).success) {
			return NextResponse.json(
				{ error: "invalid_campaign_id" },
				{ status: 400, headers },
			);
		}
		const health = await readCampaignRunHealth(
			createAdminClient(),
			workspaceId,
			campaignId,
		);
		if (!health) {
			return NextResponse.json(
				{ error: "campaign_not_found" },
				{ status: 404, headers },
			);
		}
		return NextResponse.json({ health }, { headers });
	} catch (error) {
		const auth = settingsAuthErrorResponse(error);
		if (auth) {
			auth.headers.set("Cache-Control", headers["Cache-Control"]);
			return auth;
		}
		return NextResponse.json(
			{ error: "campaign_health_unavailable" },
			{ status: 503, headers },
		);
	}
};
