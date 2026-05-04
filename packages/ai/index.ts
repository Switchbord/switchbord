// Vercel AI SDK re-exports
export * from "ai";

// @repo/ai exports
export {
	resolveModel,
	resolveModelFromConfig,
	splitModelRef,
	MODEL_OPTIONS,
	getReasoningModeForRef,
	supportsReasoning,
} from "./src/providers";
export type { LLMProvider, ModelOption, ReasoningMode } from "./src/providers";
export {
	mapLevelToOpenRouterReasoning,
	MODEL_LABEL,
	THINKING_LEVELS,
} from "./src/reasoning";
export type { ThinkingLevel } from "./src/reasoning";
export { buildSystemPrompt, buildCustomerResponseAgentPrompt } from "./src/prompts";
export type { PageContext } from "./src/prompts";
export { parseImplementerRequest } from "./src/implementer";
// BORD-327: Ship 4 — AI SDK v6 native HITL. The custom approval sentinel +
// withApprovalGate HOF was removed in favour of `needsApproval: true` on
// tool definitions + `lastAssistantMessageIsCompleteWithApprovalResponses`
// on streamText. See apps/app/app/api/ai-assistant/route.ts.
export { buildAssistantTools } from "./src/tools";
export type { ToolAccessRole, ToolPermission } from "./src/tools/permissions";
export { hasToolAccess, getMinRole, mapDbRoleToToolRole, assertToolAccess, assertWorkspaceScope, resolveWorkspaceRole } from "./src/tools/permissions";
export { ToolAccessDeniedError, WorkspaceScopeError } from "./src/tools/permissions";
export type { AgentConfig, AgentToolDef, MCPServer, AgentUseCase } from "./src/agents/types";
export { executeAgent, executeAgentJob } from "./src/agents/executor";
export type {
	AgentExecutionContext,
	AgentResult,
	AgentToolCall,
	ConversationMessage,
	ExecutionTracker,
	ExecutionTrackingHooks,
} from "./src/agents/executor";
export { redactPII, restorePII } from "./src/pii-redactor";
export type { PiiLevel, RedactionResult } from "./src/pii-redactor";
export { recordLlmUsage } from "./src/telemetry";
export type {
  LlmUsageContext,
  LlmUsageMetrics,
  LlmUsageOutcome,
  LlmUsageResult,
  LlmUsageSource,
} from "./src/telemetry";
export {
	computeCostUsd,
	lookupModelPricing,
	recordLlmUsageWithCost,
} from "./src/observability";
export type {
	ModelPricingRow,
	RecordLlmUsageInput,
} from "./src/observability";

// BORD-565: Futura campaign responder AI executor (server-only)
export { runFuturaResponderExecutor } from "./src/campaign-responder/futura-executor";
export type { FuturaResponderExecutorInput } from "./src/campaign-responder/futura-executor";
