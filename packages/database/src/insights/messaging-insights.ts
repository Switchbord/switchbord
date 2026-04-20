/**
 * BORD-222: Messaging insights query layer
 *
 * Workspace-scoped analytics queries for messaging metrics.
 * All functions require workspaceId as the first parameter.
 * Uses createAdminClient() for Supabase queries and fails gracefully with empty results.
 */

import { createAdminClient } from "../impl";

// ─── Period type ───

export type InsightsPeriod = "day" | "week" | "month";

// ─── Result types ───

export interface MessagingVolumePoint {
	readonly date: string;
	readonly sent: number;
	readonly received: number;
}

export interface MessagingVolumeResult {
	readonly period: InsightsPeriod;
	readonly data: readonly MessagingVolumePoint[];
}

export interface ChannelBreakdown {
	readonly channel: string;
	readonly count: number;
}

export interface MessagingByChannelResult {
	readonly channels: readonly ChannelBreakdown[];
}

export interface ConversationResolutionTimeResult {
	readonly period: InsightsPeriod;
	readonly avgResolutionTimeMs: number | null;
	readonly medianResolutionTimeMs: number | null;
	readonly resolvedCount: number;
}

export interface InboundOutboundRatioResult {
	readonly period: InsightsPeriod;
	readonly inbound: number;
	readonly outbound: number;
	readonly ratio: number | null;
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

const periodToTruncateMs = (period: InsightsPeriod): number => {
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

const bucketByPeriod = (period: InsightsPeriod, timestamp: string): string => {
	const ms = Date.parse(timestamp);
	const bucketMs = periodToTruncateMs(period);
	const bucketStart = Math.floor(ms / bucketMs) * bucketMs;
	return toDateString(new Date(bucketStart).toISOString());
};

// ─── Queries ───

/**
 * Get messaging volume (messages sent/received) grouped by period.
 */
export const getMessagingVolume = async (
	workspaceId: string,
	period: InsightsPeriod = "day",
): Promise<MessagingVolumeResult> => {
	try {
		const admin = createAdminClient();
		const lookbackStart = new Date(
			Date.now() - periodToLookbackMs(period) * 30, // look back 30 periods
		).toISOString();

		const [outboundResult, inboundResult] = await Promise.all([
			admin
				.from("messages")
				.select("created_at")
				.eq("workspace_id", workspaceId)
				.eq("direction", "outbound")
				.gte("created_at", lookbackStart)
				.order("created_at", { ascending: true })
				.limit(10000),
			admin
				.from("messages")
				.select("created_at")
				.eq("workspace_id", workspaceId)
				.eq("direction", "inbound")
				.gte("created_at", lookbackStart)
				.order("created_at", { ascending: true })
				.limit(10000),
		]);

		if (outboundResult.error || inboundResult.error) {
			console.warn(
				`[insights] getMessagingVolume query failed: ${outboundResult.error?.message ?? inboundResult.error?.message}`,
			);
			return { period, data: [] };
		}

		const bucketMap = new Map<string, { sent: number; received: number }>();

		for (const row of outboundResult.data ?? []) {
			const key = bucketByPeriod(period, row.created_at);
			const existing = bucketMap.get(key) ?? { sent: 0, received: 0 };
			existing.sent += 1;
			bucketMap.set(key, existing);
		}

		for (const row of inboundResult.data ?? []) {
			const key = bucketByPeriod(period, row.created_at);
			const existing = bucketMap.get(key) ?? { sent: 0, received: 0 };
			existing.received += 1;
			bucketMap.set(key, existing);
		}

		const data = Array.from(bucketMap.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([date, counts]) => ({
				date,
				sent: counts.sent,
				received: counts.received,
			}));

		return { period, data };
	} catch (err) {
		console.warn(
			`[insights] getMessagingVolume failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, data: [] };
	}
};

/**
 * Get messaging breakdown by channel (WhatsApp only for now).
 */
export const getMessagingByChannel = async (
	workspaceId: string,
): Promise<MessagingByChannelResult> => {
	try {
		const admin = createAdminClient();

		// Query channels for the workspace to determine channel types
		const channelsResult = await admin
			.from("channels")
			.select("id, channel_type")
			.eq("workspace_id", workspaceId);

		if (channelsResult.error) {
			console.warn(
				`[insights] getMessagingByChannel channels query failed: ${channelsResult.error.message}`,
			);
			return { channels: [] };
		}

		const channels = channelsResult.data ?? [];
		if (channels.length === 0) {
			return { channels: [] };
		}

		// Count messages per channel
		const channelIdToType = new Map(
			channels.map((c) => [c.id, c.channel_type]),
		);
		const channelIds = channels.map((c) => c.id);

		const messagesResult = await admin
			.from("messages")
			.select("channel_id")
			.eq("workspace_id", workspaceId)
			.in("channel_id", channelIds)
			.limit(50000);

		if (messagesResult.error) {
			console.warn(
				`[insights] getMessagingByChannel messages query failed: ${messagesResult.error.message}`,
			);
			return { channels: [] };
		}

		const countByType = new Map<string, number>();
		for (const row of messagesResult.data ?? []) {
			const type = channelIdToType.get(row.channel_id) ?? "unknown";
			countByType.set(type, (countByType.get(type) ?? 0) + 1);
		}

		const result: ChannelBreakdown[] = Array.from(countByType.entries()).map(
			([channel, count]) => ({ channel, count }),
		);

		return { channels: result };
	} catch (err) {
		console.warn(
			`[insights] getMessagingByChannel failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { channels: [] };
	}
};

/**
 * Get average conversation resolution time for the given period.
 */
export const getConversationResolutionTime = async (
	workspaceId: string,
	period: InsightsPeriod = "week",
): Promise<ConversationResolutionTimeResult> => {
	try {
		const admin = createAdminClient();
		const lookbackStart = new Date(
			Date.now() - periodToLookbackMs(period),
		).toISOString();

		// Find resolved conversations in the lookback window
		const result = await admin
			.from("conversations")
			.select("created_at, updated_at, status")
			.eq("workspace_id", workspaceId)
			.eq("status", "resolved")
			.gte("updated_at", lookbackStart)
			.limit(5000);

		if (result.error) {
			console.warn(
				`[insights] getConversationResolutionTime query failed: ${result.error.message}`,
			);
			return {
				period,
				avgResolutionTimeMs: null,
				medianResolutionTimeMs: null,
				resolvedCount: 0,
			};
		}

		const rows = result.data ?? [];
		if (rows.length === 0) {
			return {
				period,
				avgResolutionTimeMs: null,
				medianResolutionTimeMs: null,
				resolvedCount: 0,
			};
		}

		const durations = rows
			.map((r) => Date.parse(r.updated_at) - Date.parse(r.created_at))
			.filter((d) => d >= 0);

		if (durations.length === 0) {
			return {
				period,
				avgResolutionTimeMs: null,
				medianResolutionTimeMs: null,
				resolvedCount: rows.length,
			};
		}

		durations.sort((a, b) => a - b);
		const sum = durations.reduce((a, b) => a + b, 0);
		const avg = Math.round(sum / durations.length);
		const mid = Math.floor(durations.length / 2);
		const median =
			durations.length % 2 === 0
				? Math.round(
						// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
						(durations[mid - 1]! +
							// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
							durations[mid]!) /
							2,
					)
				: // biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
					durations[mid]!;

		return {
			period,
			avgResolutionTimeMs: avg,
			medianResolutionTimeMs: median,
			resolvedCount: rows.length,
		};
	} catch (err) {
		console.warn(
			`[insights] getConversationResolutionTime failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return {
			period,
			avgResolutionTimeMs: null,
			medianResolutionTimeMs: null,
			resolvedCount: 0,
		};
	}
};

/**
 * Get inbound vs outbound message counts for the given period.
 */
export const getInboundOutboundRatio = async (
	workspaceId: string,
	period: InsightsPeriod = "week",
): Promise<InboundOutboundRatioResult> => {
	try {
		const admin = createAdminClient();
		const lookbackStart = new Date(
			Date.now() - periodToLookbackMs(period),
		).toISOString();

		const [inboundResult, outboundResult] = await Promise.all([
			admin
				.from("messages")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.eq("direction", "inbound")
				.gte("created_at", lookbackStart),
			admin
				.from("messages")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId)
				.eq("direction", "outbound")
				.gte("created_at", lookbackStart),
		]);

		if (inboundResult.error || outboundResult.error) {
			console.warn(
				`[insights] getInboundOutboundRatio query failed: ${inboundResult.error?.message ?? outboundResult.error?.message}`,
			);
			return { period, inbound: 0, outbound: 0, ratio: null };
		}

		const inbound = inboundResult.count ?? 0;
		const outbound = outboundResult.count ?? 0;
		const ratio =
			outbound > 0 ? Math.round((inbound / outbound) * 1000) / 1000 : null;

		return { period, inbound, outbound, ratio };
	} catch (err) {
		console.warn(
			`[insights] getInboundOutboundRatio failed: ${err instanceof Error ? err.message : String(err)}`,
		);
		return { period, inbound: 0, outbound: 0, ratio: null };
	}
};
