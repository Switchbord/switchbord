/**
 * BORD-222: Workspace insights query layer
 *
 * Workspace-scoped analytics queries for workspace health and growth metrics.
 * All functions require workspaceId as the first parameter.
 * Uses createAdminClient() for Supabase queries and fails gracefully with empty results.
 */

import { createAdminClient } from "../impl";
import type { InsightsPeriod } from "./messaging-insights";

// ─── Result types ───

export interface WorkspaceHealthScoreResult {
	readonly workspaceId: string;
	readonly score: number; // 0–100 composite score
	readonly components: {
		readonly avgResponseTimeMs: number | null;
		readonly resolutionRate: number | null;
		readonly failedMessageRate: number | null;
		readonly webhookHealthRate: number | null;
	};
}

export interface GrowthMetricsContactPoint {
	readonly date: string;
	readonly totalContacts: number;
}

export interface GrowthMetricsConversationPoint {
	readonly date: string;
	readonly totalConversations: number;
}

export interface GrowthMetricsResult {
	readonly period: InsightsPeriod;
	readonly contactsGrowth: readonly GrowthMetricsContactPoint[];
	readonly conversationVolumeTrend: readonly GrowthMetricsConversationPoint[];
}

// ─── Helpers ───

const periodToLookbackMs = (period: InsightsPeriod): number => {
	switch (period) {
		case "day":
			return 24 * 60 * 60 * 1000;
		case "week":
			return 7 * 24 * 60 * 60 * 1000;
		case "month":
			return 30 * 24 * 60 * 60 * 1000;
	}
};

const toDateString = (iso: string): string => iso.slice(0, 10);

// ─── Queries ───

/**
 * Compute a composite workspace health score (0–100) based on:
 * - Average response time (faster = better)
 * - Resolution rate (higher = better)
 * - Failed message rate (lower = better)
 * - Webhook health rate (higher = better)
 */
export const getWorkspaceHealthScore = async (
	workspaceId: string,
): Promise<WorkspaceHealthScoreResult> => {
	try {
		const admin = createAdminClient();
		const sevenDaysAgo = new Date(
			Date.now() - 7 * 24 * 60 * 60 * 1000,
		).toISOString();

		const [
			resolvedResult,
			totalConvResult,
			failedMessagesResult,
			totalOutboundResult,
			webhookValidResult,
			webhookTotalResult,
		] = await Promise.all([
			// Resolved conversations in last 7 days
			admin
				.from("conversations")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.eq("status", "resolved")
				.gte("updated_at", sevenDaysAgo),
			// Total conversations active in last 7 days
			admin
				.from("conversations")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.gte("updated_at", sevenDaysAgo),
			// Failed outbound messages in last 7 days
			admin
				.from("messages")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.eq("direction", "outbound")
				.eq("status", "failed")
				.gte("created_at", sevenDaysAgo),
			// Total outbound messages in last 7 days
			admin
				.from("messages")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.eq("direction", "outbound")
				.gte("created_at", sevenDaysAgo),
			// Valid webhooks in last 7 days
			admin
				.from("webhook_events")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.eq("signature_valid", true)
				.gte("received_at", sevenDaysAgo),
			// Total webhooks in last 7 days
			admin
				.from("webhook_events")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.gte("received_at", sevenDaysAgo),
		]);

		const resolvedCount = resolvedResult.count ?? 0;
		const totalConvCount = totalConvResult.count ?? 0;
		const failedMessages = failedMessagesResult.count ?? 0;
		const totalOutbound = totalOutboundResult.count ?? 0;
		const webhookValid = webhookValidResult.count ?? 0;
		const webhookTotal = webhookTotalResult.count ?? 0;

		// Component scores
		const resolutionRate =
			totalConvCount > 0 ? resolvedCount / totalConvCount : null;
		const failedMessageRate =
			totalOutbound > 0 ? failedMessages / totalOutbound : null;
		const webhookHealthRate =
			webhookTotal > 0 ? webhookValid / webhookTotal : null;

		// Response time from messaging events (best-effort)
		const messagingEventsResult = await admin
			.from("messaging_events")
			.select("created_at, event_type, payload")
			.eq("workspace_id", workspaceId)
			.in("event_type", [
				"message.inbound_received",
				"message.sent",
			])
			.gte("created_at", sevenDaysAgo)
			.order("created_at", { ascending: true })
			.limit(5000);

		let avgResponseTimeMs: number | null = null;
		if (!messagingEventsResult.error && messagingEventsResult.data) {
			// Simple approximation: find time gaps between inbound and sent events
			const events = messagingEventsResult.data;
			const responseTimes: number[] = [];
			let lastInboundAt: string | null = null;

			for (const event of events) {
				if (event.event_type === "message.inbound_received") {
					lastInboundAt = event.created_at;
				} else if (
					event.event_type === "message.sent" &&
					lastInboundAt
				) {
					const gap =
						Date.parse(event.created_at) -
						Date.parse(lastInboundAt);
					if (gap >= 0 && gap < 24 * 60 * 60 * 1000) {
						responseTimes.push(gap);
					}
					lastInboundAt = null;
				}
			}

			if (responseTimes.length > 0) {
				const sum = responseTimes.reduce((a, b) => a + b, 0);
				avgResponseTimeMs = Math.round(sum / responseTimes.length);
			}
		}

		// Composite score calculation (0–100)
		let score = 50; // neutral baseline

		// Resolution rate contribution (0–25 points)
		if (resolutionRate !== null) {
			score += Math.round(resolutionRate * 25);
		}

		// Failed message rate contribution (0–25 points, inverted)
		if (failedMessageRate !== null) {
			score += Math.round((1 - failedMessageRate) * 25);
		}

		// Webhook health rate contribution (0–25 points)
		if (webhookHealthRate !== null) {
			score += Math.round(webhookHealthRate * 25);
		}

		// Response time contribution (0–25 points)
		// Under 5 min = 25, under 15 min = 20, under 1 hour = 15, under 4 hours = 10, over 4 hours = 5
		if (avgResponseTimeMs !== null) {
			if (avgResponseTimeMs < 5 * 60 * 1000) score += 25;
			else if (avgResponseTimeMs < 15 * 60 * 1000) score += 20;
			else if (avgResponseTimeMs < 60 * 60 * 1000) score += 15;
			else if (avgResponseTimeMs < 4 * 60 * 60 * 1000) score += 10;
			else score += 5;
		}

		// Clamp to 0–100
		score = Math.max(0, Math.min(100, score));

		return {
			workspaceId,
			score,
			components: {
				avgResponseTimeMs,
				resolutionRate:
					resolutionRate !== null
						? Math.round(resolutionRate * 10000) / 10000
						: null,
				failedMessageRate:
					failedMessageRate !== null
						? Math.round(failedMessageRate * 10000) / 10000
						: null,
				webhookHealthRate:
					webhookHealthRate !== null
						? Math.round(webhookHealthRate * 10000) / 10000
						: null,
			},
		};
	} catch (err) {
		console.warn(
			`[insights] getWorkspaceHealthScore failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return {
			workspaceId,
			score: 0,
			components: {
				avgResponseTimeMs: null,
				resolutionRate: null,
				failedMessageRate: null,
				webhookHealthRate: null,
			},
		};
	}
};

/**
 * Get growth metrics: contacts growth and conversation volume trend.
 * Returns daily snapshots for the lookback period.
 */
export const getGrowthMetrics = async (
	workspaceId: string,
	period: InsightsPeriod = "month",
): Promise<GrowthMetricsResult> => {
	try {
		const admin = createAdminClient();
		const lookbackMs = periodToLookbackMs(period) * 30; // 30 periods for trend
		const lookbackStart = new Date(Date.now() - lookbackMs).toISOString();

		// Contacts: created_at grouped by day
		const contactsResult = await admin
			.from("contacts")
			.select("created_at")
			.eq("workspace_id", workspaceId)
			.gte("created_at", lookbackStart)
			.order("created_at", { ascending: true })
			.limit(50000);

		// Conversations: created_at grouped by day
		const conversationsResult = await admin
			.from("conversations")
			.select("created_at")
			.eq("workspace_id", workspaceId)
			.gte("created_at", lookbackStart)
			.order("created_at", { ascending: true })
			.limit(50000);

		if (contactsResult.error || conversationsResult.error) {
			console.warn(
				`[insights] getGrowthMetrics query failed: ${contactsResult.error?.message ?? conversationsResult.error?.message}`,
			);
			return { period, contactsGrowth: [], conversationVolumeTrend: [] };
		}

		// Aggregate contacts by day
		const contactsByDay = new Map<string, number>();
		for (const row of contactsResult.data ?? []) {
			const date = toDateString(row.created_at);
			contactsByDay.set(date, (contactsByDay.get(date) ?? 0) + 1);
		}

		// Cumulative contacts
		const contactDates = Array.from(contactsByDay.entries()).sort(
			([a], [b]) => a.localeCompare(b),
		);
		let cumulativeContacts = 0;
		const contactsGrowth = contactDates.map(([date, count]) => {
			cumulativeContacts += count;
			return { date, totalContacts: cumulativeContacts };
		});

		// Aggregate conversations by day
		const convsByDay = new Map<string, number>();
		for (const row of conversationsResult.data ?? []) {
			const date = toDateString(row.created_at);
			convsByDay.set(date, (convsByDay.get(date) ?? 0) + 1);
		}

		// Cumulative conversations
		const convDates = Array.from(convsByDay.entries()).sort(
			([a], [b]) => a.localeCompare(b),
		);
		let cumulativeConvs = 0;
		const conversationVolumeTrend = convDates.map(([date, count]) => {
			cumulativeConvs += count;
			return { date, totalConversations: cumulativeConvs };
		});

		return {
			period,
			contactsGrowth,
			conversationVolumeTrend,
		};
	} catch (err) {
		console.warn(
			`[insights] getGrowthMetrics failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, contactsGrowth: [], conversationVolumeTrend: [] };
	}
};
