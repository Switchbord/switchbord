/**
 * BORD-225: Token spend spike alert worker job handler
 *
 * Can be triggered manually or via cron.
 * Calls checkTokenSpendSpike() from @repo/database.
 */

import { checkTokenSpendSpike, type SpikeAlertResult } from "@repo/database";

export const handleSpikeAlert = async (): Promise<SpikeAlertResult> => {
	console.info("[spike-alert-job] Starting spike alert job");
	const result = await checkTokenSpendSpike();
	console.info(
		`[spike-alert-job] Completed: spikeDetected=${result.spikeDetected}, factor=${result.factor}x`,
	);
	return result;
};
