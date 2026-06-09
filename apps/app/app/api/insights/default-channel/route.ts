/**
 * BORD-847: PATCH /api/insights/default-channel
 *
 * Sets (or clears, when channelId is null) the per-workspace default Insights
 * channel. Validates that the channel belongs to the workspace before writing.
 */
import {
	createAdminClient,
	setWorkspaceDefaultInsightsChannel,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

export const PATCH = async (request: Request) => {
	try {
		const { workspaceId } = await requireOperationsAccess();

		const body = (await request.json().catch(() => null)) as {
			channelId?: string | null;
		} | null;

		if (
			!body ||
			!(
				body.channelId === null ||
				body.channelId === undefined ||
				typeof body.channelId === "string"
			)
		) {
			return NextResponse.json({ error: "invalid_body" }, { status: 400 });
		}

		const channelId =
			typeof body.channelId === "string" && body.channelId.length > 0
				? body.channelId
				: null;

		const admin = createAdminClient();
		await setWorkspaceDefaultInsightsChannel(admin, workspaceId, channelId);

		return NextResponse.json({ ok: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			error.message === "workspace_channel_not_found"
		) {
			return NextResponse.json(
				{ error: "channel_not_found" },
				{ status: 404 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "insights_default_channel_failed",
			},
			{ status: 500 },
		);
	}
};
