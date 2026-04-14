begin;

-- LLM provider credential bindings (similar to workspace_secret_bindings but for AI providers)
-- Supports: openai, anthropic, openrouter
-- Credentials stored in Supabase Vault

alter table app_private.workspace_secret_bindings
  drop constraint workspace_secret_bindings_secret_kind_check;

alter table app_private.workspace_secret_bindings
  add constraint workspace_secret_bindings_secret_kind_check check (
    secret_kind in (
      -- WhatsApp provider secrets (existing)
      'meta-access-token',
      'webhook-signing-secret',
      'meta-verify-token',
      -- LLM provider API keys (new)
      'openai-api-key',
      'anthropic-api-key',
      'openrouter-api-key'
    )
  );

-- LLM provider configuration table (non-secret config: selected models, usage tracking)
create table if not exists public.llm_provider_configs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null check (provider in ('openai', 'anthropic', 'openrouter')),
  is_enabled boolean not null default true,
  -- Model selections by use case
  workflow_model text,           -- model for agent/workflow creation (e.g. 'claude-sonnet-4-5')
  conversation_model text,       -- model for customer conversation responses (e.g. 'gpt-4o-mini')
  -- Usage tracking (approximate, updated by worker)
  total_tokens_used bigint not null default 0,
  total_requests bigint not null default 0,
  estimated_spend_usd numeric(10, 4) not null default 0,
  last_used_at timestamptz,
  -- Config
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, provider)
);

-- RLS for llm_provider_configs
alter table public.llm_provider_configs enable row level security;

create policy "workspace members can view llm configs"
  on public.llm_provider_configs for select
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  );

create policy "workspace owners can manage llm configs"
  on public.llm_provider_configs for all
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid() and role in ('owner', 'admin')
    )
  );

-- AI agent configurations (ElevenLabs-inspired schema)
create table if not exists public.ai_agents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  description text,
  -- LLM config
  provider text not null default 'anthropic' check (provider in ('openai', 'anthropic', 'openrouter')),
  model text not null default 'claude-sonnet-4-5',
  system_prompt text not null default '',
  first_message text,
  temperature numeric(3, 2) not null default 0.7,
  max_tokens integer not null default 1024,
  -- Tool config (JSON array of tool definitions)
  tools jsonb not null default '[]'::jsonb,
  -- MCP server connections
  mcp_servers jsonb not null default '[]'::jsonb,
  -- Use case tag
  use_case text check (use_case in ('assistant', 'customer_response', 'workflow', 'campaign', 'support')),
  is_active boolean not null default true,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.ai_agents enable row level security;

create policy "workspace members can view agents"
  on public.ai_agents for select
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  );

create policy "workspace owners can manage agents"
  on public.ai_agents for all
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid() and role in ('owner', 'admin')
    )
  );

-- AI conversation threads (persists chat history for the in-app assistant)
create table if not exists public.ai_threads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  title text,
  -- Optional context: which entity was the user viewing?
  context_type text check (context_type in ('conversation', 'contact', 'inbox', 'settings', null)),
  context_id uuid,
  message_count integer not null default 0,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.ai_threads enable row level security;

create policy "users can manage their own threads"
  on public.ai_threads for all
  using (user_id = auth.uid());

-- AI thread messages
create table if not exists public.ai_thread_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.ai_threads(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'tool')),
  content text not null,
  -- For tool messages: the tool name and call id
  tool_name text,
  tool_call_id text,
  -- Token usage for this message (for cost tracking)
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz not null default timezone('utc', now())
);

alter table public.ai_thread_messages enable row level security;

create policy "users can manage messages in their threads"
  on public.ai_thread_messages for all
  using (
    thread_id in (
      select id from public.ai_threads where user_id = auth.uid()
    )
  );

-- Enable realtime for ai_thread_messages (for streaming updates)
alter publication supabase_realtime add table public.ai_thread_messages;

commit;
