begin;

-- ─── BORD-139: SLA tracking — first response time targets and breach alerts ───
-- Per-workspace SLA policies that define response time targets. Conversations
-- track which policy applies, when the first response was made, the SLA
-- deadline, and whether a breach occurred.

-- ─── sla_policies ──────────────────────────────────────────────────────────
create table if not exists public.sla_policies (
  id                       uuid primary key default gen_random_uuid(),
  workspace_id             uuid not null,
  name                     text not null,
  first_response_minutes   int not null default 60,
  next_response_minutes    int not null default 120,
  resolution_hours         int not null default 24,
  is_default               boolean not null default false,
  created_at               timestamptz not null default now()
  -- One default policy per workspace enforced via partial unique index below
);

-- Index for listing policies by workspace
create index if not exists sla_policies_workspace_id_idx
  on public.sla_policies (workspace_id);

-- Only one default policy per workspace (partial unique index)
create unique index if not exists sla_policies_one_default_idx
  on public.sla_policies (workspace_id)
  where is_default = true;

-- ─── Add SLA columns to conversations ─────────────────────────────────────
alter table public.conversations
  add column if not exists sla_policy_id         uuid references public.sla_policies(id) on delete set null,
  add column if not exists sla_first_response_at timestamptz,
  add column if not exists sla_breached          boolean not null default false,
  add column if not exists sla_deadline          timestamptz;

-- Index for finding breached conversations
create index if not exists conversations_sla_breached_idx
  on public.conversations (workspace_id, sla_breached)
  where sla_breached = true;

-- Index for finding conversations approaching SLA deadline
create index if not exists conversations_sla_deadline_idx
  on public.conversations (workspace_id, sla_deadline)
  where sla_deadline is not null and sla_breached = false;

-- ─── RLS policies for sla_policies ────────────────────────────────────────
alter table public.sla_policies enable row level security;

create policy "Workspace members can read SLA policies"
  on public.sla_policies for select
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can insert SLA policies"
  on public.sla_policies for insert
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can update SLA policies"
  on public.sla_policies for update
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  )
  with check (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

create policy "Workspace members can delete SLA policies"
  on public.sla_policies for delete
  using (
    workspace_id in (select workspace_id from public.workspace_members where user_id = auth.uid())
  );

-- ─── RLS policies for conversations SLA columns ──────────────────────────
-- Conversations already have RLS enabled; these columns inherit the existing
-- policies. No additional RLS needed.

comment on table public.sla_policies is 'BORD-139: SLA policies defining response time targets per workspace';

commit;
