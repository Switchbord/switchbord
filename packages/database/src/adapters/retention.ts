/**
 * BORD-228: Retention sweep engine
 *
 * For each workspace with data_retention_enabled=true:
 * - Calculates cutoff date (now - retention_days)
 * - Deletes messaging_events older than cutoff
 * - Deletes conversations older than cutoff (cascade handles related data)
 * - Deletes audit_logs older than cutoff, except the Embedded Signup markers
 *   (EMBEDDED_SIGNUP_MARKER_ACTIONS with metadata.source = "embedded_signup")
 * - Logs how many rows were deleted per table per workspace
 *
 * Fail-open: continues processing other workspaces if one fails.
 * Returns aggregate stats across all workspaces.
 */

import {
	EMBEDDED_SIGNUP_MARKER_ACTIONS,
	EMBEDDED_SIGNUP_MARKER_SOURCE,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { createAdminClient } from "../admin-client";

// The new columns (retention_days, data_retention_enabled) are not yet in
// the generated Database type. We use a loosely-typed client for queries
// referencing those columns.
// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
type UntypedClient = SupabaseClient<any>;

const asUntyped = (admin: SupabaseClient<Database>): UntypedClient =>
	admin as UntypedClient;

// ─── Types ───

export interface RetentionSweepResult {
	workspacesProcessed: number;
	totalRowsDeleted: {
		messaging_events: number;
		conversations: number;
		audit_logs: number;
	};
}

// ─── Per-workspace sweep ───

const sweepWorkspace = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	retentionDays: number,
): Promise<{
	messaging_events: number;
	conversations: number;
	audit_logs: number;
}> => {
	const cutoffDate = new Date(
		Date.now() - retentionDays * 24 * 60 * 60 * 1000,
	).toISOString();

	console.info(
		`[retention] Sweeping workspace ${workspaceId} with cutoff ${cutoffDate} (${retentionDays} days)`,
	);

	// Delete messaging_events older than cutoff
	const messagingDelete = await admin
		.from("messaging_events")
		.delete()
		.eq("workspace_id", workspaceId)
		.lt("created_at", cutoffDate);

	if (messagingDelete.error) {
		throw new Error(
			`Failed to delete messaging_events for workspace ${workspaceId}: ${messagingDelete.error.message}`,
		);
	}
	const messagingDeleted = messagingDelete.count ?? 0;

	// Delete conversations older than cutoff
	// (cascade will handle messages, conversation_tags, etc.)
	const conversationsDelete = await admin
		.from("conversations")
		.delete()
		.eq("workspace_id", workspaceId)
		.lt("created_at", cutoffDate);

	if (conversationsDelete.error) {
		throw new Error(
			`Failed to delete conversations for workspace ${workspaceId}: ${conversationsDelete.error.message}`,
		);
	}
	const conversationsDeleted = conversationsDelete.count ?? 0;

	// Delete audit_logs older than cutoff, except the Embedded Signup markers:
	// rows with one of EMBEDDED_SIGNUP_MARKER_ACTIONS AND
	// metadata.source = "embedded_signup". Settings reads them to know the
	// number needs no App Secret of its own; deleting them would send the
	// tenant back to Getting Started after the retention window. Every other
	// row, including the same actions from any other source, is deleted.
	const markerActions = `(${EMBEDDED_SIGNUP_MARKER_ACTIONS.map((action) => `"${action}"`).join(",")})`;
	const otherAuditDelete = await admin
		.from("audit_logs")
		.delete()
		.eq("workspace_id", workspaceId)
		.lt("created_at", cutoffDate)
		.not("action", "in", markerActions);

	if (otherAuditDelete.error) {
		throw new Error(
			`Failed to delete audit_logs for workspace ${workspaceId}: ${otherAuditDelete.error.message}`,
		);
	}

	// The same actions from another source (settings, wizard, import). A row
	// with no source at all is kept: these actions always record one.
	const nonMarkerDelete = await asUntyped(admin)
		.from("audit_logs")
		.delete()
		.eq("workspace_id", workspaceId)
		.lt("created_at", cutoffDate)
		.in("action", [...EMBEDDED_SIGNUP_MARKER_ACTIONS])
		.neq("metadata->>source", EMBEDDED_SIGNUP_MARKER_SOURCE);

	if (nonMarkerDelete.error) {
		throw new Error(
			`Failed to delete audit_logs for workspace ${workspaceId}: ${nonMarkerDelete.error.message}`,
		);
	}
	const auditDeleted =
		(otherAuditDelete.count ?? 0) + (nonMarkerDelete.count ?? 0);

	console.info(
		`[retention] Workspace ${workspaceId} deleted: messaging_events=${messagingDeleted}, conversations=${conversationsDeleted}, audit_logs=${auditDeleted}`,
	);

	return {
		messaging_events: messagingDeleted,
		conversations: conversationsDeleted,
		audit_logs: auditDeleted,
	};
};

// ─── Main entry point ───

/**
 * Execute the retention sweep across all workspaces with data_retention_enabled=true.
 *
 * Fail-open: logs errors but continues processing other workspaces.
 *
 * @returns Aggregate stats: workspaces processed and total rows deleted per table.
 */
export const executeRetentionSweep =
	async (): Promise<RetentionSweepResult> => {
		console.info("[retention] Starting retention sweep");

		const admin = createAdminClient();
		const untyped = asUntyped(admin);

		// Find all workspaces with data retention enabled
		// Uses untyped client because data_retention_enabled and retention_days
		// columns are not yet in the generated Database type.
		const { data: workspaces, error: fetchError } = await untyped
			.from("workspaces")
			.select("id, retention_days, data_retention_enabled")
			.eq("data_retention_enabled", true);

		if (fetchError) {
			throw new Error(
				`[retention] Failed to fetch workspaces: ${fetchError.message}`,
			);
		}

		if (!workspaces || workspaces.length === 0) {
			console.info("[retention] No workspaces with data retention enabled");
			return {
				workspacesProcessed: 0,
				totalRowsDeleted: {
					messaging_events: 0,
					conversations: 0,
					audit_logs: 0,
				},
			};
		}

		console.info(
			`[retention] Found ${workspaces.length} workspace(s) with data retention enabled`,
		);

		const totals = {
			messaging_events: 0,
			conversations: 0,
			audit_logs: 0,
		};
		let workspacesProcessed = 0;

		for (const workspace of workspaces as Array<{
			id: string;
			retention_days: number | null;
			data_retention_enabled: boolean;
		}>) {
			// Skip if retention_days is null (null means keep forever)
			if (workspace.retention_days == null) {
				console.info(
					`[retention] Workspace ${workspace.id} has retention_enabled but retention_days is null — skipping (keep forever)`,
				);
				continue;
			}

			// Ensure minimum retention of 30 days for safety
			const retentionDays = Math.max(workspace.retention_days, 30);

			try {
				const result = await sweepWorkspace(admin, workspace.id, retentionDays);
				totals.messaging_events += result.messaging_events;
				totals.conversations += result.conversations;
				totals.audit_logs += result.audit_logs;
				workspacesProcessed += 1;
			} catch (err) {
				// Fail-open: log but continue with other workspaces
				console.warn(
					`[retention] Failed to sweep workspace ${workspace.id}: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}

		console.info(
			`[retention] Completed retention sweep: ${workspacesProcessed}/${workspaces.length} workspace(s) processed, deleted: messaging_events=${totals.messaging_events}, conversations=${totals.conversations}, audit_logs=${totals.audit_logs}`,
		);

		return {
			workspacesProcessed,
			totalRowsDeleted: totals,
		};
	};
