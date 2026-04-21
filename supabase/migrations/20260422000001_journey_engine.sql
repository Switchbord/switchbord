-- journey_runs: one row per contact per journey execution
create table if not exists public.journey_runs (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references public.workspaces(id) on delete cascade,
  journey_id       uuid not null references public.journeys(id) on delete cascade,
  contact_id       uuid not null references public.contacts(id) on delete cascade,
  channel_id       uuid references public.channels(id) on delete set null,
  status           text not null default 'running' check (status in ('running', 'waiting', 'completed', 'failed', 'cancelled')),
  current_node_id  text,                        -- which node we are currently at
  context          jsonb not null default '{}',  -- runtime variables (last_button_id, etc.)
  started_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  completed_at     timestamptz
);
create index if not exists journey_runs_contact_idx on public.journey_runs(contact_id, status);
create index if not exists journey_runs_workspace_idx on public.journey_runs(workspace_id, status);

-- journey_run_waits: park a run until the contact replies
create table if not exists public.journey_run_waits (
  id               uuid primary key default gen_random_uuid(),
  journey_run_id   uuid not null references public.journey_runs(id) on delete cascade,
  contact_id       uuid not null references public.contacts(id) on delete cascade,
  channel_id       uuid references public.channels(id) on delete set null,
  wait_node_id     text not null,               -- the wait_for_reply node id in the graph
  resume_node_id   text not null,               -- the next node to execute when resumed
  expected_type    text not null default 'any' check (expected_type in ('button', 'text', 'any')),
  expires_at       timestamptz not null default (now() + interval '24 hours'),
  created_at       timestamptz not null default now()
);
create unique index if not exists journey_run_waits_contact_unique
  on public.journey_run_waits(contact_id)
  where expires_at > now();  -- only one active wait per contact at a time
create index if not exists journey_run_waits_contact_idx on public.journey_run_waits(contact_id, expires_at);

-- RLS
alter table public.journey_runs enable row level security;
alter table public.journey_run_waits enable row level security;

create policy journey_runs_workspace_select on public.journey_runs for select
  using (workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid()));
create policy journey_runs_workspace_insert on public.journey_runs for insert
  with check (workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid()));

create policy journey_run_waits_select on public.journey_run_waits for select
  using (journey_run_id in (select id from public.journey_runs where workspace_id in
    (select workspace_id from public.workspace_members where user_id = auth.uid())));
