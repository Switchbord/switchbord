/**
 * BORD-847: GET /api/insights/channels
 *
 * Returns the workspace's WhatsApp channels for the /insights channel selector,
 * flagging the current per-workspace default (workspaces.default_insights_channel_id).
 */
import {
	createAdminClient,
	getWorkspaceDefaultInsightsChannelId,
	listWorkspaceChannelsForInsights,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

export const GET = async () => {
	try {
		const { workspaceId } = await requireOperationsAccess();
		const admin = createAdminClient();

		const [channels, defaultChannelId] = await Promise.all([
			listWorkspaceChannelsForInsights(admin, workspaceId),
			getWorkspaceDefaultInsightsChannelId(admin, workspaceId),
		]);

		return NextResponse.json({
			channels: channels.map((channel) => ({
				id: channel.id,
				displayName: channel.displayName,
				phoneE164: channel.phoneE164,
				isDefault: channel.id === defaultChannelId,
			})),
		});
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
				error:
					error instanceof Error ? error.message : "insights_channels_failed",
			},
			{ status: 500 },
		);
	}
};
