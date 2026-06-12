import {
	createAdminClient,
	getConversationSourceBreakdown,
	getConversationSourcesByDay,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

const parseIntegerParam = (value: string | null, fallback: number) => {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) ? parsed : fallback;
};

// BORD-850: Conversation Sources view. Returns the daily stacked series by
// default, or a per-source drill-down breakdown when `?source=` is supplied.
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
		const source = searchParams.get("source");

		// "all" is the explicit sentinel for no channel filter.
		const channelId = channel && channel !== "all" ? channel : undefined;
		const opts = {
			channelId,
			fromIso: from
				? new Date(`${from}T00:00:00.000Z`).toISOString()
				: undefined,
			toIso: to ? new Date(`${to}T23:59:59.999Z`).toISOString() : undefined,
			sinceDays,
		};

		const admin = createAdminClient();

		if (source === "campaign" || source === "meta_ad") {
			const breakdown = await getConversationSourceBreakdown(
				admin,
				workspaceId,
				source,
				opts,
			);
			return NextResponse.json({ source, breakdown });
		}

		const series = await getConversationSourcesByDay(admin, workspaceId, opts);
		return NextResponse.json({ series });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[insights-sources] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "conversation_sources_failed" },
			{ status: 500 },
		);
	}
};
