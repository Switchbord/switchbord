/**
 * BORD-225: Cron endpoint for token spend spike alert
 *
 * GET|POST /api/internal/cron/spike-alert
 * Vercel Cron sends GET daily at 14:00 UTC (apps/api/vercel.json); POST
 * stays for manual triggers. Auth: apps/api/lib/cron-auth.ts (BORD-1105).
 * Read-only: compares the last hour's LLM spend with the 7-day hourly
 * average and logs a warning on a 3x spike, so one daily run samples one
 * hour. Hourly runs need a Pro team or the EventBridge move (A3).
 */

import { checkTokenSpendSpike } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { rejectUnauthorizedCronRequest } from "@/lib/cron-auth";

const handleSpikeAlert = async (request: Request) => {
	const rejection = rejectUnauthorizedCronRequest(request);
	if (rejection) {
		return rejection;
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

export const GET = handleSpikeAlert;
export const POST = handleSpikeAlert;
