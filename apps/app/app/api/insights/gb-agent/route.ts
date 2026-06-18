import {
	createAdminClient,
	getGbAgentInsightsFromSupabase,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

/**
 * BORD-741: GB-Agent rollout + refinement analytics surface.
 *
 * Read-only, workspace-scoped rollup of GB-Agent / Response AI draft-run
 * telemetry (requests / completions / timeouts / failures, outcome breakdown,
 * edit-distance distribution, time-to-send percentiles, grouped by operator /
 * mode / workspace). No cost-control gate — usage is just visible and the JSON
 * is directly exportable.
 */

const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

const parseIntegerParam = (value: string | null, fallback: number) => {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) ? parsed : fallback;
};

const isDateOnly = (value: string): boolean =>
	/^\d{4}-\d{2}-\d{2}$/.test(value);

const toFromIso = (value: string | null): string | undefined => {
	if (!value) return undefined;
	if (isDateOnly(value)) return `${value}T00:00:00.000Z`;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
};

const toToIso = (value: string | null): string | undefined => {
	if (!value) return undefined;
	if (isDateOnly(value)) return `${value}T23:59:59.999Z`;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
};

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireOperationsAccess();
		const { searchParams } = new URL(request.url);
		const sinceDays = Math.round(
			clamp(parseIntegerParam(searchParams.get("sinceDays"), 30), 1, 365),
		);
		const fromIso = toFromIso(searchParams.get("from"));
		const toIso = toToIso(searchParams.get("to"));
		const metrics = await getGbAgentInsightsFromSupabase(
			createAdminClient(),
			workspaceId,
			{ sinceDays, fromIso, toIso },
		);
		return NextResponse.json(metrics);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[gb-agent-insights] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "gb_agent_metrics_failed" },
			{ status: 500 },
		);
	}
};
