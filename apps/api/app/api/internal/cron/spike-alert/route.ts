/**
 * BORD-225: Cron endpoint for token spend spike alert
 *
 * POST /api/internal/cron/spike-alert
 * Protected by CRON_SECRET env var.
 * Calls checkTokenSpendSpike() and returns result.
 */

import { checkTokenSpendSpike } from "@repo/database";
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
		const result = await checkTokenSpendSpike();
		return Response.json({
			success: true,
			spikeDetected: result.spikeDetected,
			currentSpend: result.currentSpend,
			averageSpend: result.averageSpend,
			factor: result.factor,
		});
	} catch (error) {
		console.error(
			`[spike-alert-cron] Failed: ${error instanceof Error ? error.message : String(error)}`,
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
