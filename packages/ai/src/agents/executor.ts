/**
 * Agent executor — runs an agent with context and returns the result.
 *
 * BORD-140: The core execution engine for Margaret agents.
 */
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { generateText, stepCountIs } from "ai";
import type { ToolSet } from "ai";
import type { z } from "zod";
import { buildCustomerResponseAgentPrompt } from "../prompts";
import { redactPII, restorePII } from "../pii-redactor";
import type { PiiLevel } from "../pii-redactor";
import { buildAssistantTools } from "../tools";
import type { AgentConfig, AgentToolDef } from "./types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AgentExecutionContext = {
	agent: AgentConfig;
	workspaceId: string;
	conversationId: string;
	messages: ConversationMessage[];
	apiKey: string;
	tracking?: ExecutionTrackingHooks;
};

export type ConversationMessage = {
	id: string;
	role: "user" | "assistant" | "system";
	content: string;
	createdAt: string;
};

export type AgentResult = {
	text: string;
	toolCalls: AgentToolCall[];
	usage: {
		promptTokens: number;
		completionTokens: number;
		totalTokens: number;
	};
	finishReason: string;
	durationMs: number;
};

export type AgentToolCall = {
	name: string;
	args: Record<string, unknown>;
	result: unknown;
	durationMs: number;
};

// ---------------------------------------------------------------------------
// Tool assembly
// ---------------------------------------------------------------------------

/**
 * Resolves agent tool definitions to Vercel AI SDK tool objects.
 * BORD-236: Uses buildAssistantTools factory for RBAC + workspace scoping.
 * Currently maps built-in tools; webhook/MCP tools are future work.
 */
async function assembleTools(
	agentTools: AgentToolDef[],
	workspaceId: string,
	actorUserId?: string,
): Promise<ToolSet> {
	const allTools = await buildAssistantTools(workspaceId, actorUserId);
	const tools: ToolSet = {};

	for (const toolDef of agentTools) {
		if (toolDef.type === "function" && toolDef.handler) {
			// Map handler name to built-in tool
			const builtin = (allTools as Record<string, unknown>)[toolDef.handler];
			if (builtin) {
				tools[toolDef.name || toolDef.handler] = builtin as any;
			}
		}
		// webhook tools: POST to URL — future
		// MCP tools: connect to MCP server — future
	}

	// Add core read-only tools for non-responder agent use cases. Customer-facing
	// responders bypass this helper entirely until a vetted responder tool gateway
	// exists.
	if (!tools.searchConversations) {
		tools.searchConversations = allTools.searchConversations;
	}
	if (!tools.getContactDetails) {
		tools.getContactDetails = allTools.getContactDetails;
	}

	return tools;
}

// ---------------------------------------------------------------------------
// Message history builder
// ---------------------------------------------------------------------------

/**
 * Converts conversation messages to AI SDK message format.
 * Caps at the last `maxMessages` for context window management.
 * Optionally redacts PII from message content.
 */
function buildMessageHistory(
	messages: ConversationMessage[],
	maxMessages = 20,
	piiEnabled?: boolean,
	piiLevel?: PiiLevel,
): { role: "user" | "assistant"; content: string }[] {
	const recent = messages.slice(-maxMessages);

	return recent
		.filter((m) => m.role === "user" || m.role === "assistant")
		.map((m) => ({
			role: m.role as "user" | "assistant",
			content: m.content,
		}));
}

// ---------------------------------------------------------------------------
// Main executor
// ---------------------------------------------------------------------------

/**
 * Execute an agent with the given context.
 *
 * - Resolves the LLM model from the agent's provider config
 * - Builds a system prompt from the agent's config + use case
 * - Assembles conversation history (last 20 messages)
 * - Merges agent tools with built-in tools
 * - Calls generateText with the assembled context
 * - Returns the result with token usage and tool call traces
 */
export async function executeAgent(
	context: AgentExecutionContext,
): Promise<AgentResult> {
	const startTime = Date.now();
	const executionId = crypto.randomUUID();

	// Call tracking onStart hook if provided
	await context.tracking?.onStart?.(executionId);

	try {
		// 1. Resolve model
		const { resolveModel } = await import("../providers");
		const model = resolveModel(
			context.agent.provider,
			context.agent.model,
			context.apiKey,
		);

		// 2. Build system prompt
		const systemPrompt = buildCustomerResponseAgentPrompt(
			context.agent.name,
			context.agent.systemPrompt,
		);

		// 3. Build message history (with optional PII redaction)
		const piiEnabled = context.agent.piiPseudonymizationEnabled ?? false;
		const piiLevel = context.agent.piiLevel ?? "conservative";

		let piiTokens = new Map<string, string>();
		let rawMessages = buildMessageHistory(context.messages);

		if (piiEnabled) {
			const redactedMessages = rawMessages.map((m) => {
				const result = redactPII(m.content, piiLevel);
				// Merge tokens from all messages into one map
				for (const [token, original] of result.tokens) {
					piiTokens.set(token, original);
				}
				return { ...m, content: result.redacted };
			});
			rawMessages = redactedMessages;
		}

		const messages = rawMessages;

		// 4. Assemble tools (BORD-236: with RBAC + workspace scoping).
		// Customer-facing responders must not inherit Margaret's actorless
		// system-context tool surface. Until BORD-472 ships a vetted responder
		// tool gateway with an explicit runtime role/allowlist, responder agents
		// run with no tools.
		const tools =
			context.agent.useCase === "customer_response"
				? {}
				: await assembleTools(context.agent.tools || [], context.workspaceId);

		// 5. Execute
		const toolCalls: AgentToolCall[] = [];

		const result = await generateText({
			model,
			system: systemPrompt,
			messages,
			tools,
			temperature: context.agent.temperature,
			maxOutputTokens: context.agent.maxTokens,
			stopWhen: stepCountIs(5), // Safety: max 5 steps
			onStepFinish: ({ toolCalls: tc, toolResults }) => {
				for (let i = 0; i < tc.length; i++) {
					const tcItem = tc[i];
					if (tcItem) {
						toolCalls.push({
							name: tcItem.toolName,
							args: tcItem.input as Record<string, unknown>,
							result: toolResults[i]?.output ?? null,
							durationMs: 0, // We don't get per-tool timing from AI SDK
						});
					}
				}
			},
		});

		const durationMs = Date.now() - startTime;

		// Restore PII tokens in the response text if pseudonymization was enabled
		const responseText = piiEnabled
			? restorePII(result.text, piiTokens)
			: result.text;

		const agentResult: AgentResult = {
			text: responseText,
			toolCalls,
			usage: {
				promptTokens: result.usage.inputTokens ?? 0,
				completionTokens: result.usage.outputTokens ?? 0,
				totalTokens: (result.usage.inputTokens ?? 0) + (result.usage.outputTokens ?? 0),
			},
			finishReason: result.finishReason ?? "unknown",
			durationMs,
		};

		// Call tracking onComplete hook if provided
		await context.tracking?.onComplete?.(executionId, agentResult);

		return agentResult;
	} catch (error) {
		const durationMs = Date.now() - startTime;
		const errorMessage = error instanceof Error ? error.message : "Unknown execution error";

		// Call tracking onFailure hook if provided
		await context.tracking?.onFailure?.(executionId, errorMessage, durationMs);

		// Re-throw so the caller can handle it
		throw error;
	}
}

// ---------------------------------------------------------------------------
// Execution tracking types
// ---------------------------------------------------------------------------

export type ExecutionTracker = {
	recordStart: (executionId: string) => Promise<void>;
	recordComplete: (
		executionId: string,
		result: AgentResult,
	) => Promise<void>;
	recordFailure: (
		executionId: string,
		error: string,
		durationMs: number,
	) => Promise<void>;
};

export type ExecutionTrackingHooks = {
	onStart?: (executionId: string) => Promise<void>;
	onComplete?: (executionId: string, result: AgentResult) => Promise<void>;
	onFailure?: (executionId: string, error: string, durationMs: number) => Promise<void>;
};

// ---------------------------------------------------------------------------
// Higher-level entry point for worker integration
// ---------------------------------------------------------------------------

/**
 * Execute an agent for a conversation — fetches messages from DB, runs agent, returns result.
 * This is the function the worker calls.
 *
 * Optionally accepts tracking hooks to persist execution records.
 */
export async function executeAgentJob(params: {
	agentConfig: AgentConfig;
	workspaceId: string;
	conversationId: string;
	apiKey: string;
	getMessages: (conversationId: string, limit: number) => Promise<ConversationMessage[]>;
	tracking?: ExecutionTrackingHooks;
}): Promise<AgentResult> {
	const messages = await params.getMessages(params.conversationId, 20);

	return executeAgent({
		agent: params.agentConfig,
		workspaceId: params.workspaceId,
		conversationId: params.conversationId,
		messages,
		apiKey: params.apiKey,
		tracking: params.tracking,
	});
}
