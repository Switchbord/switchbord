/**
 * Agent configuration types — ElevenLabs-inspired schema.
 */

export type AgentUseCase =
	| "assistant"
	| "customer_response"
	| "workflow"
	| "campaign"
	| "support";

export type ToolType = "webhook" | "function" | "mcp";

export interface AgentToolDef {
	type: ToolType;
	name: string;
	description: string;
	// webhook tools
	url?: string;
	method?: "POST" | "GET";
	headers?: Record<string, string>;
	// function tools (predefined in @repo/ai)
	handler?: string;
	// MCP tools
	serverUrl?: string;
	apiKey?: string;
	toolsFilter?: string[];
}

export interface MCPServer {
	name: string;
	url: string;
	apiKey?: string;
	toolsFilter?: string[];
}

export type AgentSendMode = "auto_send" | "draft_only";

export interface AgentConfig {
	id: string;
	name: string;
	description?: string;
	provider: "openai" | "anthropic" | "openrouter" | "ollama" | "vllm";
	model: string;
	systemPrompt: string;
	firstMessage?: string;
	temperature: number;
	maxTokens: number;
	tools: AgentToolDef[];
	mcpServers: MCPServer[];
	useCase: AgentUseCase;
	isActive: boolean;
	sendMode: AgentSendMode;
	// GDPR Art.25: PII pseudonymization settings
	piiPseudonymizationEnabled?: boolean;
	piiLevel?: "conservative" | "aggressive";
}
