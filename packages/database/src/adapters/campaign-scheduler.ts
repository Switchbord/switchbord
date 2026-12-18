import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../types";
import { settleCampaignDispatchInSupabase } from "./campaign-settlement";
import { nowIso } from "./shared";

// ─── BORD-136: Campaign scheduler adapter — cron-based job processing ───

/** Shape returned by getDueScheduledCampaigns. */
export interface DueCampaignRow {
	readonly id: string;
	readonly workspace_id: string;
	readonly name: string;
	readonly status: string;
	readonly send_start_at: string | null;
	readonly template_id: string | null;
	readonly channel_id: string;
}

/**
 * getDueScheduledCampaigns — finds campaigns where status = 'scheduled'
 * AND send_start_at <= now(). Optionally scoped to a single workspace.
 */
export const getDueScheduledCampaigns = async (
	admin: SupabaseClient<Database>,
	workspaceId?: string,
): Promise<readonly DueCampaignRow[]> => {
	const now = nowIso();

	let query = admin
		.from("campaigns")
		.select(
			"id, workspace_id, name, status, send_start_at, template_id, channel_id",
		)
		.eq("status", "scheduled")
		.lte("send_start_at", now)
		.order("send_start_at", { ascending: true });

	if (workspaceId) {
		query = query.eq("workspace_id", workspaceId);
	}

	const { data, error } = await query;

	if (error) {
		throw new Error(`getDueScheduledCampaigns: ${error.message}`);
	}

	return (data ?? []) as DueCampaignRow[];
};

/**
 * markCampaignProcessing — atomically sets status to 'running' only if
 * the campaign is still in 'scheduled' status. Returns true if the
 * update was applied (i.e. this worker won the race), false otherwise.
 */
export const markCampaignProcessing = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
): Promise<boolean> => {
	const { data, error } = await admin
		.from("campaigns")
		.update({ status: "running" })
		.eq("id", campaignId)
		.eq("status", "scheduled")
		.select("id")
		.maybeSingle();

	if (error) {
		throw new Error(`markCampaignProcessing: ${error.message}`);
	}

	return data !== null;
};

/** A partial dispatch must not cancel jobs already queued by the scheduler. */
export const markCampaignFailed = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	errorMessage: string,
	workspaceId: string,
): Promise<void> => {
	const { data, error } = await admin
		.from("campaigns")
		.select("id, workspace_id, updated_at, metadata")
		.eq("workspace_id", workspaceId)
		.eq("id", campaignId)
		.eq("status", "running")
		.maybeSingle();
	if (error) {
		throw new Error(`markCampaignFailed: ${error.message}`);
	}
	if (data) await settleCampaignDispatchInSupabase(admin, data, errorMessage);
};
