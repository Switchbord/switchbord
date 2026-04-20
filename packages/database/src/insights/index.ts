/**
 * BORD-222: Insights query layer — barrel export
 *
 * All functions require workspaceId as the first parameter.
 * Each returns a typed result object and fails gracefully with empty results.
 */

export {
	type AgentUsageEntry,
	type AgentUsageStatsResult,
	type CostEstimateEntry,
	type CostEstimateResult,
	getAgentUsageStats,
	getCostEstimate,
	getTokenSpendByModel,
	getTokenSpendTrend,
	type TokenSpendByModelEntry,
	type TokenSpendByModelResult,
	type TokenSpendTrendPoint,
	type TokenSpendTrendResult,
} from "./ai-insights";
export {
	type ChannelBreakdown,
	type ConversationResolutionTimeResult,
	getConversationResolutionTime,
	getInboundOutboundRatio,
	getMessagingByChannel,
	getMessagingVolume,
	type InboundOutboundRatioResult,
	type InsightsPeriod,
	type MessagingByChannelResult,
	type MessagingVolumePoint,
	type MessagingVolumeResult,
} from "./messaging-insights";

export {
	type GrowthMetricsContactPoint,
	type GrowthMetricsConversationPoint,
	type GrowthMetricsResult,
	getGrowthMetrics,
	getWorkspaceHealthScore,
	type WorkspaceHealthScoreResult,
} from "./workspace-insights";
