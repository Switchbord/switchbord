/**
 * BORD-221: Cron endpoint for daily analytics rollup
 *
 * GET|POST /api/internal/cron/daily-rollup
 * Vercel Cron sends GET daily at 00:30 UTC (apps/api/vercel.json); POST
 * stays for manual triggers. Auth: apps/api/lib/cron-auth.ts (BORD-1105).
 * Rolls up the previous UTC day into the analytics_daily_* tables
 * (read + upsert, no deletes).
 */

import { executeDailyRollup } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { rejectUnauthorizedCronRequest } from "@/lib/cron-auth";

const handleDailyRollup = async (request: Request) => {
	const rejection = rejectUnauthorizedCronRequest(request);
	if (rejection) {
		return rejection;
	}

	try {
		const result = await executeDailyRollup();
		return Response.json({
			success: true,
			date: result.date,
			workspacesProcessed: result.workspacesProcessed,
		});
	} catch (error) {
		console.error(
			`[daily-rollup-cron] Failed: ${error instanceof Error ? error.message : String(error)}`,
		);
		captureException(error);
		return Response.json(
			{
				success: false,
				error: error instanceof Error ? error.message : "Unknown error",
			},
			{ status: 500 },
		);
	}
};

export const GET = handleDailyRollup;
export const POST = handleDailyRollup;
