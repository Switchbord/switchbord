-- LLM usage telemetry events (BORD-217)
-- One row per LLM call. Cost derived at query time from llm_model_pricing.
create table if not exists public.llm_usage_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source text not null,           -- 'margaret' | 'agent_customer' | 'agent_custom'
  source_ref text,                -- thread_id | execution_id
  provider text not null,         -- 'openai' | 'anthropic' | 'openrouter'
  model text not null,            -- 'gpt-4o' | 'claude-sonnet-4-20250514' etc
  input_tokens integer,
  output_tokens integer,
  total_tokens integer,
  outcome text not null default 'success',  -- 'success' | 'error' | 'timeout'
  error_type text,                -- e.g. 'rate_limit', 'context_length_exceeded'
  actor_user_id uuid,             -- who triggered (null for agent)
  agent_id uuid,                  -- which agent (null for Margaret)
  conversation_id uuid,           -- which conversation
  request_id text,                -- for deduplication + tracing
  duration_ms integer,            -- wall-clock duration of the LLM call
  created_at timestamptz not null default timezone('utc', now())
);

-- RLS: workspace-scoped
alter table public.llm_usage_events enable row level security;
create policy "Workspace members can read their own usage events"
  on public.llm_usage_events for select
  to authenticated
  using (workspace_id in (
    select ws.id from public.workspaces ws
    inner join public.workspace_members wm on wm.workspace_id = ws.id
    where wm.user_id = auth.uid()
  ));

-- Service role can insert
create policy "Service role can insert usage events"
  on public.llm_usage_events for insert
  to service_role
  with check (true);

-- Index for common queries
create index idx_llm_usage_events_workspace_created on public.llm_usage_events(workspace_id, created_at desc);
create index idx_llm_usage_events_source on public.llm_usage_events(source, created_at desc);

-- Prevent duplicate request_id within a workspace
create unique index idx_llm_usage_events_request_id on public.llm_usage_events(workspace_id, request_id) where request_id is not null;

comment on table public.llm_usage_events is 'LLM call telemetry. Cost is derived at query time from model pricing data.';
