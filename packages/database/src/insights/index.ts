/**
 * BORD-222: Insights query layer — barrel export
 *
 * All functions require workspaceId as the first parameter.
 * Each returns a typed result object and fails gracefully with empty results.
 */

export {
	getMessagingVolume,
	getMessagingByChannel,
	getConversationResolutionTime,
	getInboundOutboundRatio,
	type InsightsPeriod,
	type MessagingVolumePoint,
	type MessagingVolumeResult,
	type ChannelBreakdown,
	type MessagingByChannelResult,
	type ConversationResolutionTimeResult,
	type InboundOutboundRatioResult,
} from "./messaging-insights";

export {
	getTokenSpendByModel,
	getTokenSpendTrend,
	getAgentUsageStats,
	getCostEstimate,
	type TokenSpendByModelEntry,
	type TokenSpendByModelResult,
	type TokenSpendTrendPoint,
	type TokenSpendTrendResult,
	type AgentUsageEntry,
	type AgentUsageStatsResult,
	type CostEstimateEntry,
	type CostEstimateResult,
} from "./ai-insights";

export {
	getWorkspaceHealthScore,
	getGrowthMetrics,
	type WorkspaceHealthScoreResult,
	type GrowthMetricsContactPoint,
	type GrowthMetricsConversationPoint,
	type GrowthMetricsResult,
} from "./workspace-insights";
