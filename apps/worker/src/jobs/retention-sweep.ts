/**
 * BORD-228: Retention sweep worker job handler
 *
 * Can be triggered manually or via cron.
 * Calls executeRetentionSweep() from @repo/database.
 */

import {
	executeRetentionSweep,
	type RetentionSweepResult,
} from "@repo/database";

export const handleRetentionSweep = async (): Promise<RetentionSweepResult> => {
	console.info("[retention-sweep-job] Starting retention sweep job");
	const result = await executeRetentionSweep();
	console.info(
		`[retention-sweep-job] Completed: ${result.workspacesProcessed} workspace(s) processed, deleted: messaging_events=${result.totalRowsDeleted.messaging_events}, conversations=${result.totalRowsDeleted.conversations}, audit_logs=${result.totalRowsDeleted.audit_logs}`,
	);
	return result;
};
