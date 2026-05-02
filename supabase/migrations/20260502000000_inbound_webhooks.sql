begin;

create table if not exists public.inbound_webhook_configs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  slug text not null,
  secret_hash text not null,
  secret_prefix text not null,
  is_enabled boolean not null default false,
  action_type text not null default 'transactional_template_send',
  channel_id uuid references public.channels(id) on delete set null,
  template_name text,
  template_locale text,
  mapping jsonb not null default '{}'::jsonb,
  allowed_template_names text[] not null default '{}',
  dry_run boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  last_triggered_at timestamptz,
  constraint inbound_webhook_configs_action_type_check
    check (action_type in ('transactional_template_send')),
  constraint inbound_webhook_configs_slug_format_check
    check (slug ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  constraint inbound_webhook_configs_mapping_object_check
    check (jsonb_typeof(mapping) = 'object')
);

create unique index if not exists idx_inbound_webhook_configs_workspace_slug
  on public.inbound_webhook_configs (workspace_id, slug);

create unique index if not exists idx_inbound_webhook_configs_slug
  on public.inbound_webhook_configs (slug);

create index if not exists idx_inbound_webhook_configs_workspace
  on public.inbound_webhook_configs (workspace_id, created_at desc);

create index if not exists idx_inbound_webhook_configs_enabled
  on public.inbound_webhook_configs (slug)
  where is_enabled = true;

create trigger inbound_webhook_configs_set_updated_at
before update on public.inbound_webhook_configs
for each row execute function app.set_updated_at();

create table if not exists public.inbound_webhook_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  config_id uuid not null references public.inbound_webhook_configs(id) on delete cascade,
  status text not null default 'received',
  signature_valid boolean not null default false,
  idempotency_key text,
  request_headers jsonb not null default '{}'::jsonb,
  payload jsonb not null default '{}'::jsonb,
  mapped_request jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  created_at timestamptz not null default timezone('utc', now()),
  processed_at timestamptz,
  constraint inbound_webhook_runs_status_check
    check (status in ('received', 'verified', 'queued', 'completed', 'failed', 'dry_run', 'skipped_duplicate')),
  constraint inbound_webhook_runs_headers_object_check
    check (jsonb_typeof(request_headers) = 'object'),
  constraint inbound_webhook_runs_payload_object_check
    check (jsonb_typeof(payload) in ('object', 'array')),
  constraint inbound_webhook_runs_mapped_object_check
    check (jsonb_typeof(mapped_request) = 'object')
);

create index if not exists idx_inbound_webhook_runs_workspace_created
  on public.inbound_webhook_runs (workspace_id, created_at desc);

create index if not exists idx_inbound_webhook_runs_config_created
  on public.inbound_webhook_runs (config_id, created_at desc);

create unique index if not exists idx_inbound_webhook_runs_config_idempotency
  on public.inbound_webhook_runs (config_id, idempotency_key)
  where idempotency_key is not null and signature_valid = true;

alter table public.inbound_webhook_configs enable row level security;
alter table public.inbound_webhook_runs enable row level security;

create policy "inbound webhook config read access"
on public.inbound_webhook_configs
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create policy "inbound webhook config management"
on public.inbound_webhook_configs
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

create policy "inbound webhook run read access"
on public.inbound_webhook_runs
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create policy "inbound webhook run management"
on public.inbound_webhook_runs
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

commit;
