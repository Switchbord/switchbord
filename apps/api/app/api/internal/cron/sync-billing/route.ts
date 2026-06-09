/**
 * BORD-852: Cron endpoint for the daily WhatsApp billing/charges sync.
 *
 * POST /api/internal/cron/sync-billing
 * Protected by the CRON_SECRET env var (same Bearer pattern as the other
 * internal crons — daily-rollup, spike-alert, retention-sweep).
 *
 * Iterates every workspace with an active WhatsApp channel that carries a
 * waba_id and calls syncWorkspaceBillingMetrics, which pulls pricing_analytics
 * + analytics from the Meta Graph API and upserts the daily rollup tables.
 * Fail-open per workspace.
 *
 * NOTE: register the schedule in apps/api/vercel.json `crons` (the production
 * deploy reads paths via the existing /cron/* rewrite). A daily cadence
 * (e.g. "30 2 * * *") is appropriate; pricing_analytics is a daily rollup.
 */

import {
	createAdminClient,
	syncAllWorkspacesBillingMetrics,
} from "@repo/database";
import { captureException } from "@repo/observability/error";

export const POST = async (request: Request) => {
	const cronSecret = process.env.CRON_SECRET;
	if (!cronSecret && process.env.NODE_ENV === "production") {
		return Response.json(
			{ success: false, error: "cron_secret_missing" },
			{ status: 503 },
		);
	}
	if (cronSecret) {
		const authHeader = request.headers.get("authorization");
		const providedSecret = authHeader?.startsWith("Bearer ")
			? authHeader.slice("Bearer ".length)
			: undefined;
		if (providedSecret !== cronSecret) {
			return Response.json(
				{ success: false, error: "unauthorized" },
				{ status: 401 },
			);
		}
	}

	try {
		const admin = createAdminClient();
		const result = await syncAllWorkspacesBillingMetrics(admin, {
			sinceDays: 30,
		});
		return Response.json({
			success: true,
			workspacesProcessed: result.workspacesProcessed,
			totalDaysIngested: result.totalDaysIngested,
		});
	} catch (error) {
		console.error(
			`[sync-billing-cron] Failed: ${error instanceof Error ? error.message : String(error)}`,
		);
		captureException(error);
		return Response.json(
			{
				success: false,
				error: "sync_billing_failed",
			},
			{ status: 500 },
		);
	}
};
