begin;

-- ─── Agent evaluations ───
-- Tracks quality metrics, latency, token usage and user feedback per agent run.

create table if not exists public.agent_evaluations (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null,
  agent_id         uuid not null,
  conversation_id  uuid,
  model            text not null,
  input_tokens     integer,
  output_tokens    integer,
  latency_ms       integer,          -- time from request to first token
  total_latency_ms integer,          -- total request time
  user_rating      smallint,         -- 1-5 thumbs up/down from user
  auto_score       numeric,          -- automated quality score 0-1
  feedback_text    text,             -- optional user feedback
  created_at       timestamptz not null default now()
);

-- Index for the common query pattern: list evaluations by workspace + agent over time
create index if not exists agent_evaluations_workspace_agent_created_idx
  on public.agent_evaluations (workspace_id, agent_id, created_at desc);

-- ─── A/B test configuration ───
-- Allows workspace owners to run model comparison tests on agents.

create table if not exists public.agent_ab_tests (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null,
  agent_id       uuid not null,
  model_a        text not null,
  model_b        text not null,
  traffic_split  numeric not null default 0.5,  -- 0.5 = 50/50 split
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Index for looking up active tests per agent
create index if not exists agent_ab_tests_workspace_agent_active_idx
  on public.agent_ab_tests (workspace_id, agent_id)
  where is_active = true;

-- Updated-at trigger for agent_ab_tests
drop trigger if exists agent_ab_tests_updated_at on public.agent_ab_tests;
create trigger agent_ab_tests_updated_at
  before update on public.agent_ab_tests
  for each row
  execute function public.handle_updated_at();

-- RLS policies
alter table public.agent_evaluations enable row level security;
alter table public.agent_ab_tests enable row level security;

create policy "Workspace members can read evaluations"
  on public.agent_evaluations for select
  using (workspace_id in (select workspace_id from workspace_members where user_id = auth.uid()));

create policy "Workspace members can insert evaluations"
  on public.agent_evaluations for insert
  with check (workspace_id in (select workspace_id from workspace_members where user_id = auth.uid()));

create policy "Workspace members can manage ab tests"
  on public.agent_ab_tests for all
  using (workspace_id in (select workspace_id from workspace_members where user_id = auth.uid()));

commit;
