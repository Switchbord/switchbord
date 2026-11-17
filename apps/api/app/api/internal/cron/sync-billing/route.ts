/**
 * BORD-852: Cron endpoint for the daily WhatsApp billing/charges sync.
 *
 * GET|POST /api/internal/cron/sync-billing
 * Vercel Cron sends GET with `Authorization: Bearer <CRON_SECRET>`; POST stays
 * for manual triggers. Auth: apps/api/lib/cron-auth.ts (BORD-1105).
 *
 * Iterates every workspace with an active WhatsApp channel that carries a
 * waba_id and calls syncWorkspaceBillingMetrics, which pulls pricing_analytics
 * + analytics from the Meta Graph API and upserts the daily rollup tables.
 * Fail-open per workspace.
 *
 * Scheduled daily at 02:30 UTC in apps/api/vercel.json `crons`
 * (pricing_analytics is a daily rollup).
 */

import {
	createAdminClient,
	syncAllWorkspacesBillingMetrics,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { rejectUnauthorizedCronRequest } from "@/lib/cron-auth";

const handleSyncBilling = async (request: Request) => {
	const rejection = rejectUnauthorizedCronRequest(request);
	if (rejection) {
		return rejection;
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

export const GET = handleSyncBilling;
export const POST = handleSyncBilling;
