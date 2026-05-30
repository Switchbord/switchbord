import {
	createAdminClient,
	getResponderReviewMetricsInSupabase,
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

const parseFloatParam = (value: string | null, fallback: number) => {
	const parsed = Number.parseFloat(value ?? "");
	return Number.isFinite(parsed) ? parsed : fallback;
};

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireOperationsAccess();
		const { searchParams } = new URL(request.url);
		const sinceDays = Math.round(
			clamp(parseIntegerParam(searchParams.get("sinceDays"), 30), 1, 365),
		);
		const lowConfidenceThreshold = clamp(
			parseFloatParam(searchParams.get("lowConfidenceThreshold"), 0.6),
			0,
			1,
		);
		const metrics = await getResponderReviewMetricsInSupabase(
			createAdminClient(),
			workspaceId,
			{ sinceDays, lowConfidenceThreshold },
		);
		return NextResponse.json(metrics);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[responder-insights] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "responder_metrics_failed" },
			{ status: 500 },
		);
	}
};
