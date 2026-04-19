/**
 * BORD-221: Daily rollup worker job handler
 *
 * Can be triggered manually or via cron.
 * Calls executeDailyRollup() from @repo/database.
 */

import { executeDailyRollup } from "@repo/database";

export const handleDailyRollup = async (): Promise<{
	date: string;
	workspacesProcessed: number;
}> => {
	console.info("[daily-rollup-job] Starting daily rollup job");
	const result = await executeDailyRollup();
	console.info(
		`[daily-rollup-job] Completed: ${result.workspacesProcessed} workspace(s) processed for ${result.date}`,
	);
	return result;
};
