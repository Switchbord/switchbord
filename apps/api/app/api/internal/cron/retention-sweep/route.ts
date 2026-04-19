/**
 * BORD-228: Cron endpoint for data retention sweep
 *
 * POST /api/internal/cron/retention-sweep
 * Protected by CRON_SECRET env var.
 * Calls executeRetentionSweep() and returns result.
 */

import { executeRetentionSweep } from "@repo/database";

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
		const result = await executeRetentionSweep();
		return Response.json({
			success: true,
			workspacesProcessed: result.workspacesProcessed,
			totalRowsDeleted: result.totalRowsDeleted,
		});
	} catch (err) {
		console.error(
			`[retention-sweep-cron] Failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return Response.json(
			{
				success: false,
				error: err instanceof Error ? err.message : "Unknown error",
			},
			{ status: 500 },
		);
	}
};
