/**
 * BORD-228: Cron endpoint for data retention sweep
 *
 * GET|POST /api/internal/cron/retention-sweep
 * Vercel Cron sends GET daily at 03:00 UTC (apps/api/vercel.json); POST
 * stays for manual triggers. Auth: apps/api/lib/cron-auth.ts.
 *
 * BORD-1105: this job DELETES data, so it does nothing unless
 * RETENTION_SWEEP_ENABLED=true (exact string). While off it answers
 * 200 { skipped: true } without touching the database. The owner decides
 * when to turn it on.
 *
 * Window when enabled (packages/database/src/adapters/retention.ts): for
 * each workspace with data_retention_enabled = true and a non-null
 * retention_days (the settings API enforces at least 30), hard-delete rows
 * whose created_at is older than now - retention_days from
 * messaging_events, conversations (their child rows, e.g. messages, go
 * with them through ON DELETE CASCADE) and audit_logs. Workspaces with
 * retention disabled or retention_days = null keep everything.
 */

import { executeRetentionSweep } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { rejectUnauthorizedCronRequest } from "@/lib/cron-auth";

const handleRetentionSweep = async (request: Request) => {
	const rejection = rejectUnauthorizedCronRequest(request);
	if (rejection) {
		return rejection;
	}

	if (process.env.RETENTION_SWEEP_ENABLED !== "true") {
		return Response.json({
			success: true,
			skipped: true,
			reason: "retention_sweep_disabled",
		});
	}

	try {
		const result = await executeRetentionSweep();
		return Response.json({
			success: true,
			workspacesProcessed: result.workspacesProcessed,
			totalRowsDeleted: result.totalRowsDeleted,
		});
	} catch (error) {
		console.error(
			`[retention-sweep-cron] Failed: ${error instanceof Error ? error.message : String(error)}`,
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

export const GET = handleRetentionSweep;
export const POST = handleRetentionSweep;
