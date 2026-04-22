-- BORD-298 + BORD-299: Typed persistence for Meta webhook lifecycle +
-- conversation/product event families.
--
-- We accept + ingest every Meta webhook field into public.webhook_events
-- already, but anything outside `messages` / `account_alerts` is currently
-- only kept as the raw envelope. This migration adds a dedicated typed
-- table so handlers can normalise + surface these events to ops dashboards
-- and downstream jobs without reprocessing the raw payload each time.

create table if not exists public.webhook_domain_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  webhook_event_id uuid not null references public.webhook_events(id) on delete cascade,
  -- Broad family grouping so ops dashboards can filter without enumerating
  -- every Meta field. One of:
  --   account | business | phone | security | calls | flows | groups |
  --   history | payments | smb | tracking | user
  event_family text not null,
  -- Exact Meta webhook field name (e.g. 'phone_number_quality_update').
  field_name text not null,
  -- Phone number id, template id, flow id, group id, waba id, etc. —
  -- nullable because some events (e.g. user_preferences) don't have a
  -- single target entity.
  entity_id text,
  severity text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now())
);

-- Replay idempotency: processing the same webhook event twice must not
-- create duplicate domain event rows. entity_id may be null so we coalesce
-- to an empty string in the unique index.
create unique index if not exists webhook_domain_events_replay_uidx
  on public.webhook_domain_events (
    webhook_event_id,
    field_name,
    coalesce(entity_id, '')
  );

-- Ops dashboard: recent events per workspace.
create index if not exists webhook_domain_events_workspace_occurred_idx
  on public.webhook_domain_events (workspace_id, occurred_at desc);

-- Counters by family/severity for a cheap dashboard tile.
create index if not exists webhook_domain_events_family_severity_idx
  on public.webhook_domain_events (workspace_id, event_family, severity);

alter table public.webhook_domain_events enable row level security;

create policy "webhook_domain_events workspace access"
on public.webhook_domain_events
for select
using (
  exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = webhook_domain_events.workspace_id
      and wm.user_id = auth.uid()
  )
);
