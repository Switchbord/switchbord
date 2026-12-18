import { createAdminClient, getCampaignWaveFromSupabase } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(
	request: Request,
	{ params }: { params: Promise<{ campaignId: string }> },
) {
	try {
		const { workspaceId } = await requireSettingsAccess({
			existingMembershipOnly: true,
			preloadAppShell: false,
		});
		const { campaignId } = await params;
		if (
			!z.uuid().safeParse(campaignId).success ||
			new URL(request.url).search
		) {
			return NextResponse.json(
				{ error: "invalid_request" },
				{ status: 400, headers },
			);
		}
		const wave = await getCampaignWaveFromSupabase(
			createAdminClient(),
			workspaceId,
			campaignId,
		);
		return wave
			? NextResponse.json(wave, { headers })
			: NextResponse.json({ error: "not_found" }, { status: 404, headers });
	} catch (error) {
		// Never forward database diagnostics or private family metadata.
		const response =
			settingsAuthErrorResponse(error) ??
			NextResponse.json({ error: "wave_unavailable" }, { status: 503 });
		response.headers.set("Cache-Control", headers["Cache-Control"]);
		return response;
	}
}
