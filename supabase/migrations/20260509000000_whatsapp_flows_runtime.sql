begin;

create table if not exists public.whatsapp_flows (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid references public.channels(id) on delete set null,
  name text not null,
  slug text not null,
  categories text[] not null default array['OTHER'],
  flow_json_version text not null default '5.0',
  data_api_version text,
  meta_flow_id text,
  meta_status text not null default 'draft',
  local_status text not null default 'draft',
  flow_json jsonb not null,
  validation_errors jsonb not null default '[]'::jsonb,
  preview_url text,
  endpoint_uri text,
  last_uploaded_flow_json_hash text,
  published_flow_json_hash text,
  published_at timestamptz,
  last_synced_at timestamptz,
  created_by text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint whatsapp_flows_status_check check (local_status in ('draft','published','deprecated','blocked','throttled','failed')),
  constraint whatsapp_flows_meta_status_check check (meta_status in ('draft','published','deprecated','blocked','throttled','failed','unknown')),
  constraint whatsapp_flows_slug_format_check check (slug ~ '^[a-z][a-z0-9_]{0,127}$'),
  constraint whatsapp_flows_categories_not_empty_check check (array_length(categories, 1) > 0),
  constraint whatsapp_flows_lowercase_status_check check (local_status = lower(local_status) and meta_status = lower(meta_status))
);

create unique index if not exists whatsapp_flows_workspace_slug_idx
  on public.whatsapp_flows(workspace_id, slug);
create unique index if not exists whatsapp_flows_workspace_meta_flow_id_idx
  on public.whatsapp_flows(workspace_id, meta_flow_id)
  where meta_flow_id is not null;
create index if not exists whatsapp_flows_workspace_status_idx
  on public.whatsapp_flows(workspace_id, local_status, meta_status);
create index if not exists whatsapp_flows_workspace_channel_idx
  on public.whatsapp_flows(workspace_id, channel_id)
  where channel_id is not null;

create table if not exists public.whatsapp_flow_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  flow_id uuid references public.whatsapp_flows(id) on delete set null,
  meta_flow_id text,
  contact_id uuid references public.contacts(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  message_id uuid references public.messages(id) on delete set null,
  campaign_id uuid references public.campaigns(id) on delete set null,
  campaign_recipient_id uuid references public.campaign_recipients(id) on delete set null,
  event_type text not null,
  event_key text not null,
  flow_token_hash text,
  response_redacted jsonb,
  response_json jsonb,
  contains_pii boolean not null default true,
  provider_event_id text,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  constraint whatsapp_flow_events_event_type_check check (event_type = lower(event_type)),
  constraint whatsapp_flow_events_flow_token_hash_check check (flow_token_hash is null or flow_token_hash ~ '^[a-f0-9]{64}$')
);

create index if not exists whatsapp_flow_events_workspace_flow_idx
  on public.whatsapp_flow_events(workspace_id, flow_id, created_at desc);
create index if not exists whatsapp_flow_events_workspace_contact_idx
  on public.whatsapp_flow_events(workspace_id, contact_id, created_at desc);
create unique index if not exists whatsapp_flow_events_event_key_idx
  on public.whatsapp_flow_events(workspace_id, event_key);
create unique index if not exists whatsapp_flow_events_provider_event_idx
  on public.whatsapp_flow_events(workspace_id, provider_event_id)
  where provider_event_id is not null;
create index if not exists whatsapp_flow_events_workspace_meta_flow_idx
  on public.whatsapp_flow_events(workspace_id, meta_flow_id, created_at desc)
  where meta_flow_id is not null;

alter table public.whatsapp_flows enable row level security;
alter table public.whatsapp_flow_events enable row level security;

drop policy if exists "whatsapp_flows workspace access" on public.whatsapp_flows;
create policy "whatsapp_flows workspace access"
on public.whatsapp_flows
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

drop policy if exists "whatsapp_flow_events workspace access" on public.whatsapp_flow_events;
create policy "whatsapp_flow_events workspace access"
on public.whatsapp_flow_events
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

drop trigger if exists trg_whatsapp_flows_updated_at on public.whatsapp_flows;
create trigger trg_whatsapp_flows_updated_at
before update on public.whatsapp_flows
for each row execute function app.set_updated_at();

-- Workspace-scope parked journey waits before Flow reply resume. Future webhook/runtime
-- streams should include workspace_id on every insert/query rather than relying on joins.
alter table public.journey_run_waits
  add column if not exists workspace_id uuid;

update public.journey_run_waits waits
set workspace_id = runs.workspace_id
from public.journey_runs runs
where waits.journey_run_id = runs.id
  and waits.workspace_id is null;

alter table public.journey_run_waits
  alter column workspace_id set not null,
  add constraint journey_run_waits_workspace_fk foreign key (workspace_id)
    references public.workspaces(id) on delete cascade;

create index if not exists journey_run_waits_workspace_contact_channel_expires_idx
  on public.journey_run_waits(workspace_id, contact_id, channel_id, expires_at);

alter table public.journey_run_waits
  drop constraint if exists journey_run_waits_expected_type_check;

alter table public.journey_run_waits
  add constraint journey_run_waits_expected_type_check
  check (expected_type in ('button', 'text', 'any', 'flow'));

-- Replace legacy join-based select policy with direct workspace policy now that waits are scoped.
drop policy if exists journey_run_waits_select on public.journey_run_waits;
drop policy if exists journey_run_waits_workspace_select on public.journey_run_waits;
create policy journey_run_waits_workspace_select
on public.journey_run_waits
for select
to authenticated
using (app.has_workspace_access(workspace_id));

drop policy if exists journey_run_waits_workspace_insert on public.journey_run_waits;
create policy journey_run_waits_workspace_insert
on public.journey_run_waits
for insert
to authenticated
with check (app.has_workspace_access(workspace_id));

commit;
