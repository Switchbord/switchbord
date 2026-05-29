/**
 * BORD-221: Cron endpoint for daily analytics rollup
 *
 * POST /api/internal/cron/daily-rollup
 * Protected by CRON_SECRET env var.
 * Calls executeDailyRollup() and returns result.
 */

import { executeDailyRollup } from "@repo/database";
import { captureException } from "@repo/observability/error";

export const POST = async (request: Request) => {
	// Validate cron secret
	const cronSecret = process.env.CRON_SECRET;
	if (cronSecret) {
		const authHeader = request.headers.get("authorization");
		const providedSecret = authHeader?.replace("Bearer ", "");
		if (providedSecret !== cronSecret) {
			return Response.json(
				{ success: false, error: "unauthorized" },
				{ status: 401 },
			);
		}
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
