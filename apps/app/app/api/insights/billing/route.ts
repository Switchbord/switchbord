import {
	createAdminClient,
	getBillingMatrix,
	syncWorkspaceBillingMetrics,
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

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const fromDateParam = (value: string | null): string | undefined =>
	value && DATE_ONLY.test(value) ? `${value}T00:00:00.000Z` : undefined;
const toDateParam = (value: string | null): string | undefined =>
	value && DATE_ONLY.test(value) ? `${value}T23:59:59.999Z` : undefined;

// BORD-852: WhatsApp Billing tab. Reads the locally-ingested billing/messaging
// rollups (never Meta live). Mirrors the channel/from/to/days param contract of
// the other /insights routes.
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
		const matrix = await getBillingMatrix(admin, workspaceId, {
			channelId,
			fromIso: fromDateParam(from),
			toIso: toDateParam(to),
			sinceDays,
		});
		return NextResponse.json({ matrix });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[insights-billing] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "billing_matrix_failed" },
			{ status: 500 },
		);
	}
};

// BORD-852: manual refresh. Triggers a synchronous billing sync for the current
// workspace (guarded by the same operations access as GET). The daily
// background sync is wired separately (apps/api cron — see
// apps/api/app/api/internal/cron/sync-billing/route.ts).
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireOperationsAccess();
		const { searchParams } = new URL(request.url);
		const sinceDays = Math.round(
			clamp(parseIntegerParam(searchParams.get("days"), 30), 1, 365),
		);

		const admin = createAdminClient();
		const summary = await syncWorkspaceBillingMetrics(admin, workspaceId, {
			sinceDays,
		});
		return NextResponse.json({ summary });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[insights-billing] Refresh error:", error);
		captureException(error);
		return NextResponse.json({ error: "billing_sync_failed" }, { status: 500 });
	}
};
