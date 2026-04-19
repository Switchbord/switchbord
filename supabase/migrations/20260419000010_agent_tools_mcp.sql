begin;

-- BORD-125: Add tool enablement and MCP server configuration to ai_agents.
-- enabled_tools: JSONB array of tool ID strings that the agent can use.
-- mcp_servers: JSONB array of McpServerConfig objects for external tool servers.

alter table public.ai_agents
  add column if not exists enabled_tools jsonb not null default '[]'::jsonb;

alter table public.ai_agents
  add column if not exists mcp_servers jsonb not null default '[]'::jsonb;

comment on column public.ai_agents.enabled_tools is 'Array of tool IDs enabled for this agent. Empty array means all tools are available.';
comment on column public.ai_agents.mcp_servers is 'Array of McpServerConfig objects for external MCP servers the agent can connect to.';

commit;
