/**
 * BORD-125: Agent tools & MCP server configuration types.
 *
 * These types model the per-agent tool enablement and MCP server
 * configuration stored as JSONB columns on the `ai_agents` table.
 */

// ---------------------------------------------------------------------------
// Agent tool configuration
// ---------------------------------------------------------------------------

/**
 * Configuration for a single tool available to an agent.
 * The `toolId` matches a key in the tools built by `buildAssistantTools`
 * in `@repo/ai` (e.g. "searchConversations", "draftMessage").
 */
export interface AgentToolConfig {
	/** Unique tool identifier (e.g. "searchConversations", "draftMessage"). */
	toolId: string;
	/** Whether this tool is enabled for the agent. */
	enabled: boolean;
	/** Optional per-tool configuration overrides. */
	config?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// MCP server configuration
// ---------------------------------------------------------------------------

/**
 * Configuration for an external MCP (Model Context Protocol) server
 * that an agent can connect to for additional tool capabilities.
 */
export interface McpServerConfig {
	/** Unique identifier for this MCP server entry. */
	id: string;
	/** Human-readable name for the server. */
	name: string;
	/** Server URL (e.g. "https://mcp.example.com/sse"). */
	url: string;
	/** Optional HTTP headers to include when connecting (e.g. auth tokens). */
	headers?: Record<string, string>;
	/** Whether this MCP server connection is enabled for the agent. */
	enabled: boolean;
}

// ---------------------------------------------------------------------------
// MCP connection test result
// ---------------------------------------------------------------------------

/** Result of testing an MCP server connection. */
export type McpConnectionStatus =
	| { status: "idle" }
	| { status: "testing" }
	| { status: "connected"; latencyMs?: number }
	| { status: "error"; error: string };
