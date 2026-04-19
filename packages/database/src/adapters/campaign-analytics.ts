import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Row } from "../../types";
import { expectData } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── BORD-88: Campaign delivery analytics ───

/** Summary stats for a single campaign's delivery performance. */
export interface CampaignDeliverySummary {
	readonly totalSent: number;
	readonly totalDelivered: number;
	readonly totalFailed: number;
	readonly readCount: number;
	readonly deliveryRate: number;
	readonly failureRate: number;
	readonly readRate: number;
}

/** A single time bucket in the delivery timeline. */
export interface DeliveryTimeBucket {
	readonly intervalStart: string;
	readonly sentCount: number;
	readonly deliveredCount: number;
}

/** Error breakdown entry grouped by error message. */
export interface ErrorBreakdownEntry {
	readonly errorMessage: string;
	readonly count: number;
}

/** Full delivery analytics for a campaign. */
export interface CampaignDeliveryAnalytics {
	readonly campaignId: string;
	readonly summary: CampaignDeliverySummary;
	readonly timeline: readonly DeliveryTimeBucket[];
	readonly errorBreakdown: readonly ErrorBreakdownEntry[];
}

/** Comparison row for getCampaignComparison. */
export interface CampaignComparisonRow {
	readonly campaignId: string;
	readonly campaignName: string;
	readonly status: string;
	readonly totalSent: number;
	readonly totalDelivered: number;
	readonly totalFailed: number;
	readonly readCount: number;
	readonly deliveryRate: number;
	readonly failureRate: number;
	readonly readRate: number;
}

/**
 * getCampaignDeliveryAnalytics — returns delivery summary, timeline, and
 * error breakdown for a single campaign.
 */
export const getCampaignDeliveryAnalytics = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignId: string,
): Promise<CampaignDeliveryAnalytics> => {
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
			`getCampaignDeliveryAnalytics: load campaign: ${campaignError.message}`,
		);
	}
	if (!campaign) {
		throw new Error(
			`getCampaignDeliveryAnalytics: campaign ${campaignId} not found in workspace ${workspaceId}`,
		);
	}

	// ── Summary from campaign_recipients ──
	const { data: recipients, error: recipientsError } = await admin
		.from("campaign_recipients")
		.select("status, error_message")
		.eq("campaign_id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId);

	if (recipientsError) {
		throw new Error(
			`getCampaignDeliveryAnalytics: load recipients: ${recipientsError.message}`,
		);
	}

	const rows = recipients ?? [];
	let totalSent = 0;
	let totalDelivered = 0;
	let totalFailed = 0;
	let readCount = 0;
	const errorMap = new Map<string, number>();

	for (const r of rows) {
		if (
			r.status === "accepted" ||
			r.status === "sent" ||
			r.status === "delivered" ||
			r.status === "read"
		) {
			totalSent += 1;
		}
		if (r.status === "delivered" || r.status === "read") {
			totalDelivered += 1;
		}
		if (r.status === "read") {
			readCount += 1;
		}
		if (r.status === "failed") {
			totalFailed += 1;
			const msg = r.error_message ?? "Unknown error";
			errorMap.set(msg, (errorMap.get(msg) ?? 0) + 1);
		}
	}

	const attempted = Math.max(totalSent, 1);
	const summary: CampaignDeliverySummary = {
		totalSent,
		totalDelivered,
		totalFailed,
		readCount,
		deliveryRate: Math.round((totalDelivered / attempted) * 100) / 100,
		failureRate: Math.round((totalFailed / attempted) * 100) / 100,
		readRate: Math.round((readCount / attempted) * 100) / 100,
	};

	// ── Error breakdown ──
	const errorBreakdown: ErrorBreakdownEntry[] = Array.from(errorMap.entries())
		.map(([errorMessage, count]) => ({ errorMessage, count }))
		.sort((a, b) => b.count - a.count);

	// ── Delivery timeline (5-minute intervals from campaign_recipients) ──
	// We read created_at buckets from campaign_recipients to build a timeline.
	// Since Supabase doesn't support date_trunc in the client SDK, we fetch
	// the raw timestamps and bucket them in JS.
	const { data: timelineRows, error: timelineError } = await admin
		.from("campaign_recipients")
		.select("created_at, status, delivered_at")
		.eq("campaign_id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId)
		.order("created_at", { ascending: true });

	if (timelineError) {
		throw new Error(
			`getCampaignDeliveryAnalytics: load timeline: ${timelineError.message}`,
		);
	}

	const bucketMap = new Map<string, { sent: number; delivered: number }>();
	const FIVE_MIN_MS = 5 * 60 * 1000;

	for (const r of timelineRows ?? []) {
		const ts = new Date(r.created_at).getTime();
		const bucketKey = new Date(
			Math.floor(ts / FIVE_MIN_MS) * FIVE_MIN_MS,
		).toISOString();

		const bucket = bucketMap.get(bucketKey) ?? { sent: 0, delivered: 0 };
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
		bucketMap.set(bucketKey, bucket);
	}

	const timeline: DeliveryTimeBucket[] = Array.from(bucketMap.entries())
		.map(([intervalStart, counts]) => ({
			intervalStart,
			sentCount: counts.sent,
			deliveredCount: counts.delivered,
		}))
		.sort((a, b) => a.intervalStart.localeCompare(b.intervalStart));

	return {
		campaignId,
		summary,
		timeline,
		errorBreakdown,
	};
};

/**
 * getCampaignComparison — returns a comparison row for each campaign in
 * the workspace (or only the specified campaign IDs).
 */
export const getCampaignComparison = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignIds?: readonly string[],
): Promise<readonly CampaignComparisonRow[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Load campaigns
	let campaignQuery = admin
		.from("campaigns")
		.select("id, name, status")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("updated_at", { ascending: false });

	if (campaignIds && campaignIds.length > 0) {
		campaignQuery = campaignQuery.in("id", [...campaignIds]);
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
		.select("campaign_id, status")
		.eq("workspace_id", resolvedWorkspaceId)
		.in("campaign_id", ids);

	if (recipientsError) {
		throw new Error(
			`getCampaignComparison: load recipients: ${recipientsError.message}`,
		);
	}

	const statsMap = new Map<
		string,
		{ sent: number; delivered: number; failed: number; read: number }
	>();

	for (const r of recipients ?? []) {
		const current = statsMap.get(r.campaign_id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
			read: 0,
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
	}

	return campaigns.map((c) => {
		const stats = statsMap.get(c.id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
			read: 0,
		};
		const attempted = Math.max(stats.sent, 1);

		return {
			campaignId: c.id,
			campaignName: c.name,
			status: c.status,
			totalSent: stats.sent,
			totalDelivered: stats.delivered,
			totalFailed: stats.failed,
			readCount: stats.read,
			deliveryRate: Math.round((stats.delivered / attempted) * 100) / 100,
			failureRate: Math.round((stats.failed / attempted) * 100) / 100,
			readRate: Math.round((stats.read / attempted) * 100) / 100,
		};
	});
};
