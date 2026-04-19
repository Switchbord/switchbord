-- BORD-221: Daily rollup summary tables for analytics dashboards
-- Pre-aggregated tables that allow fast dashboard queries without scanning
-- raw event tables each time.

-- ─── analytics_daily_message_volume ───

create table if not exists public.analytics_daily_message_volume (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  date date not null,
  inbound_count integer not null default 0,
  outbound_count integer not null default 0,
  unique_conversations integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per workspace per day
create unique index if not exists idx_admv_workspace_date
  on public.analytics_daily_message_volume(workspace_id, date);

-- Fast lookups by workspace with date range
create index if not exists idx_admv_workspace_date_range
  on public.analytics_daily_message_volume(workspace_id, date desc);

comment on table public.analytics_daily_message_volume is
  'BORD-221: Daily rollup of message volume per workspace';

-- ─── analytics_daily_token_spend ───

create table if not exists public.analytics_daily_token_spend (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  date date not null,
  model text not null,
  prompt_tokens bigint not null default 0,
  completion_tokens bigint not null default 0,
  total_tokens bigint not null default 0,
  estimated_cost numeric(12,6) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per workspace per day per model
create unique index if not exists idx_adts_workspace_date_model
  on public.analytics_daily_token_spend(workspace_id, date, model);

-- Fast lookups by workspace with date range
create index if not exists idx_adts_workspace_date_range
  on public.analytics_daily_token_spend(workspace_id, date desc);

comment on table public.analytics_daily_token_spend is
  'BORD-221: Daily rollup of LLM token spend per workspace per model';

-- ─── analytics_daily_agent_usage ───

create table if not exists public.analytics_daily_agent_usage (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  date date not null,
  agent_id uuid not null,
  call_count integer not null default 0,
  avg_latency_ms integer,
  success_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per workspace per day per agent
create unique index if not exists idx_adau_workspace_date_agent
  on public.analytics_daily_agent_usage(workspace_id, date, agent_id);

-- Fast lookups by workspace with date range
create index if not exists idx_adau_workspace_date_range
  on public.analytics_daily_agent_usage(workspace_id, date desc);

comment on table public.analytics_daily_agent_usage is
  'BORD-221: Daily rollup of AI agent usage per workspace per agent';
