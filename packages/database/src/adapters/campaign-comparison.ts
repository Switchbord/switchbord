import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../types";
import { resolveWorkspaceContext } from "./workspaces";

// ─── BORD-133: Campaign comparison dashboard ───

/** Comparison row for getCampaignComparison. */
export interface CampaignComparisonRow {
	readonly campaignId: string;
	readonly campaignName: string;
	readonly status: string;
	readonly totalSent: number;
	readonly totalDelivered: number;
	readonly totalRead: number;
	readonly totalReplied: number;
	readonly totalFailed: number;
	readonly deliveryRate: number;
	readonly readRate: number;
	readonly replyRate: number;
	readonly failureRate: number;
}

/** Sort key for comparison results. */
export type CampaignComparisonSortKey =
	| "replyRate"
	| "deliveryRate"
	| "readRate"
	| "failureRate"
	| "totalSent"
	| "totalDelivered"
	| "totalRead"
	| "totalReplied";

/** A single day's metrics for a campaign time series. */
export interface CampaignTimeSeriesPoint {
	readonly date: string;
	readonly sent: number;
	readonly delivered: number;
	readonly read: number;
	readonly replied: number;
	readonly failed: number;
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * getCampaignComparison — returns a comparison row for each campaign in the
 * workspace. If no campaign IDs are provided, only campaigns from the last
 * 30 days are included. Results are sorted by reply rate descending by default.
 */
export const getCampaignComparison = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignIds?: readonly string[],
	sortBy: CampaignComparisonSortKey = "replyRate",
): Promise<readonly CampaignComparisonRow[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Load campaigns
	let campaignQuery = admin
		.from("campaigns")
		.select("id, name, status, created_at")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("updated_at", { ascending: false });

	if (campaignIds && campaignIds.length > 0) {
		campaignQuery = campaignQuery.in("id", [...campaignIds]);
	} else {
		// Default: only campaigns from the last 30 days
		const thirtyDaysAgo = new Date(
			Date.now() - THIRTY_DAYS_MS,
		).toISOString();
		campaignQuery = campaignQuery.gte("created_at", thirtyDaysAgo);
	}

	const { data: campaignRows, error: campaignError } = await campaignQuery;

	if (campaignError) {
		throw new Error(
			`getCampaignComparison: load campaigns: ${campaignError.message}`,
		);
	}

	const campaigns = campaignRows ?? [];
	if (campaigns.length === 0) {
		return [];
	}

	const ids = campaigns.map((c) => c.id);

	// Load recipient stats per campaign
	const { data: recipients, error: recipientsError } = await admin
		.from("campaign_recipients")
		.select("campaign_id, status, contact_id")
		.eq("workspace_id", resolvedWorkspaceId)
		.in("campaign_id", ids);

	if (recipientsError) {
		throw new Error(
			`getCampaignComparison: load recipients: ${recipientsError.message}`,
		);
	}

	const statsMap = new Map<
		string,
		{
			sent: number;
			delivered: number;
			read: number;
			replied: number;
			failed: number;
		}
	>();

	// Build campaign -> Set<contact_id> map for reply lookup
	const campaignContactsMap = new Map<string, Set<string>>();

	for (const r of recipients ?? []) {
		const current = statsMap.get(r.campaign_id) ?? {
			sent: 0,
			delivered: 0,
			read: 0,
			replied: 0,
			failed: 0,
		};

		if (
			r.status === "accepted" ||
			r.status === "sent" ||
			r.status === "delivered" ||
			r.status === "read"
		) {
			current.sent += 1;
		}
		if (r.status === "delivered" || r.status === "read") {
			current.delivered += 1;
		}
		if (r.status === "read") {
			current.read += 1;
		}
		if (r.status === "failed") {
			current.failed += 1;
		}

		statsMap.set(r.campaign_id, current);

		if (r.contact_id) {
			const contactSet =
				campaignContactsMap.get(r.campaign_id) ?? new Set<string>();
			contactSet.add(r.contact_id);
			campaignContactsMap.set(r.campaign_id, contactSet);
		}
	}

	// Load reply counts: inbound messages from campaign recipient contacts
	// Collect all unique contact IDs across all campaigns
	const allContactIds = new Set<string>();
	for (const contactSet of campaignContactsMap.values()) {
		for (const id of contactSet) {
			allContactIds.add(id);
		}
	}

	const replyMap = new Map<string, number>();

	if (allContactIds.size > 0) {
		// Query inbound messages from those contacts
		const contactIdArray = [...allContactIds];
		const { data: inboundMessages, error: inboundError } = await admin
			.from("messages")
			.select("contact_id")
			.eq("workspace_id", resolvedWorkspaceId)
			.eq("direction", "inbound")
			.in("contact_id", contactIdArray);

		if (!inboundError && inboundMessages) {
			// Count inbound messages per contact
			const contactReplyCount = new Map<string, number>();
			for (const msg of inboundMessages) {
				contactReplyCount.set(
					msg.contact_id,
					(contactReplyCount.get(msg.contact_id) ?? 0) + 1,
				);
			}

			// For each campaign, sum up reply counts for its contacts
			for (const [campaignId, contactSet] of campaignContactsMap) {
				let replyCount = 0;
				for (const contactId of contactSet) {
					replyCount += contactReplyCount.get(contactId) ?? 0;
				}
				replyMap.set(campaignId, replyCount);
			}
		}
	}

	const rows: CampaignComparisonRow[] = campaigns.map((c) => {
		const stats = statsMap.get(c.id) ?? {
			sent: 0,
			delivered: 0,
			read: 0,
			replied: 0,
			failed: 0,
		};
		const totalReplied = replyMap.get(c.id) ?? 0;
		const attempted = Math.max(stats.sent, 1);

		return {
			campaignId: c.id,
			campaignName: c.name,
			status: c.status,
			totalSent: stats.sent,
			totalDelivered: stats.delivered,
			totalRead: stats.read,
			totalReplied,
			totalFailed: stats.failed,
			deliveryRate:
				Math.round((stats.delivered / attempted) * 10000) / 100,
			readRate: Math.round((stats.read / attempted) * 10000) / 100,
			replyRate:
				Math.round((totalReplied / attempted) * 10000) / 100,
			failureRate:
				Math.round((stats.failed / attempted) * 10000) / 100,
		};
	});

	// Sort by the specified key, descending
	rows.sort((a, b) => {
		const aVal = a[sortBy];
		const bVal = b[sortBy];
		if (typeof aVal === "number" && typeof bVal === "number") {
			return bVal - aVal;
		}
		return 0;
	});

	return rows;
};

/**
 * getCampaignTimeSeries — returns daily metrics for a single campaign over
 * its lifetime. Useful for individual campaign drill-down.
 */
export const getCampaignTimeSeries = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignId: string,
): Promise<readonly CampaignTimeSeriesPoint[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Verify campaign belongs to workspace
	const { data: campaign, error: campaignError } = await admin
		.from("campaigns")
		.select("id")
		.eq("id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (campaignError) {
		throw new Error(
			`getCampaignTimeSeries: load campaign: ${campaignError.message}`,
		);
	}
	if (!campaign) {
		throw new Error(
			`getCampaignTimeSeries: campaign ${campaignId} not found in workspace ${workspaceId}`,
		);
	}

	// Load recipients with timestamps
	const { data: recipients, error: recipientsError } = await admin
		.from("campaign_recipients")
		.select("status, created_at, delivered_at")
		.eq("campaign_id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId)
		.order("created_at", { ascending: true });

	if (recipientsError) {
		throw new Error(
			`getCampaignTimeSeries: load recipients: ${recipientsError.message}`,
		);
	}

	// Bucket by day
	const dayMap = new Map<
		string,
		{
			sent: number;
			delivered: number;
			read: number;
			replied: number;
			failed: number;
		}
	>();

	for (const r of recipients ?? []) {
		const dayKey = r.created_at
			? new Date(r.created_at).toISOString().slice(0, 10)
			: "unknown";

		const bucket = dayMap.get(dayKey) ?? {
			sent: 0,
			delivered: 0,
			read: 0,
			replied: 0,
			failed: 0,
		};

		if (
			r.status === "accepted" ||
			r.status === "sent" ||
			r.status === "delivered" ||
			r.status === "read"
		) {
			bucket.sent += 1;
		}
		if (r.status === "delivered" || r.status === "read") {
			bucket.delivered += 1;
		}
		if (r.status === "read") {
			bucket.read += 1;
		}
		if (r.status === "failed") {
			bucket.failed += 1;
		}

		dayMap.set(dayKey, bucket);
	}

	return Array.from(dayMap.entries())
		.map(([date, counts]) => ({
			date,
			sent: counts.sent,
			delivered: counts.delivered,
			read: counts.read,
			replied: counts.replied,
			failed: counts.failed,
		}))
		.sort((a, b) => a.date.localeCompare(b.date));
};
