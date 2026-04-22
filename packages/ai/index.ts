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
export { buildAssistantTools, withApprovalGate, APPROVAL_META } from "./src/tools";
export type { ApprovalRequest, ActionSummaryFn, ApprovalMeta } from "./src/tools";
export type { ToolAccessRole, ToolPermission } from "./src/tools/permissions";
export { hasToolAccess, getMinRole, mapDbRoleToToolRole, assertToolAccess, assertWorkspaceScope, resolveWorkspaceRole } from "./src/tools/permissions";
export { ToolAccessDeniedError, WorkspaceScopeError } from "./src/tools/permissions";
// BORD-235: Approval-gated tool pattern exports
export { APPROVAL_REQUIRED_MARKER } from "./src/tools/approval";
export type { ToolApprovalRequest, ToolApprovalResult } from "./src/tools/approval";
export { createPendingApproval, getPendingApproval, confirmApproval, rejectApproval } from "./src/tools/approval-state";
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
