begin;

-- BORD-143: Agent execution tracking table
-- Records every agent execution with token usage, tool calls, and status for dashboard analytics.

create table if not exists public.ai_agent_executions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  agent_id uuid not null references public.ai_agents(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  trigger_type text not null check (trigger_type in ('inbound_message', 'manual', 'scheduled')),
  status text not null default 'running' check (status in ('running', 'completed', 'failed', 'timeout')),
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  tool_calls jsonb not null default '[]'::jsonb, -- [{ name, args, result, duration_ms }]
  result text,              -- the final agent reply
  error text,               -- error message if failed
  duration_ms integer,      -- execution duration in ms
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

-- Index for dashboard queries: agent-level stats by time range
create index idx_agent_executions_agent_created
  on public.ai_agent_executions (agent_id, created_at desc);

-- Index for workspace-level dashboard queries
create index idx_agent_executions_workspace_created
  on public.ai_agent_executions (workspace_id, created_at desc);

-- RLS: workspace members can read their executions
alter table public.ai_agent_executions enable row level security;

create policy "workspace members can view agent executions"
  on public.ai_agent_executions for select
  using (
    workspace_id in (
      select workspace_id from public.workspace_members
      where user_id = auth.uid()
    )
  );

-- Service role can insert/update (worker writes)
-- No insert/update policy needed for authenticated users since the worker uses service role

-- Updated_at trigger
create or replace function public.update_ai_agent_executions_updated_at()
returns trigger as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$ language plpgsql;

create trigger trg_ai_agent_executions_updated_at
  before update on public.ai_agent_executions
  for each row
  execute function public.update_ai_agent_executions_updated_at();

commit;
