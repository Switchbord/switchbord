begin;

create table if not exists public.campaign_recipient_client_contexts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  campaign_recipient_id uuid not null references public.campaign_recipients(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  provider text not null default 'travio',
  travio_pratica_id text,
  resort_name text,
  target_start_date date,
  target_end_date date,
  gross_price_cents bigint check (gross_price_cents is null or gross_price_cents >= 0),
  currency text not null default 'EUR',
  family jsonb not null default '{}'::jsonb,
  last_reservations jsonb not null default '[]'::jsonb,
  source text not null default 'csv_import',
  source_import_id text,
  snapshot_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint campaign_recipient_client_contexts_currency_check
    check (currency ~ '^[A-Z]{3}$'),
  constraint campaign_recipient_client_contexts_family_object_check
    check (jsonb_typeof(family) = 'object'),
  constraint campaign_recipient_client_contexts_last_reservations_array_check
    check (jsonb_typeof(last_reservations) = 'array'),
  constraint campaign_recipient_client_contexts_dates_check
    check (target_start_date is null or target_end_date is null or target_end_date >= target_start_date)
);

create unique index if not exists campaign_recipient_client_contexts_recipient_uidx
  on public.campaign_recipient_client_contexts (workspace_id, campaign_recipient_id);

create unique index if not exists campaign_recipient_client_contexts_campaign_contact_uidx
  on public.campaign_recipient_client_contexts (workspace_id, campaign_id, contact_id);

create index if not exists campaign_recipient_client_contexts_contact_idx
  on public.campaign_recipient_client_contexts (workspace_id, contact_id, snapshot_at desc);

create index if not exists campaign_recipient_client_contexts_campaign_idx
  on public.campaign_recipient_client_contexts (workspace_id, campaign_id);

alter table public.campaign_recipient_client_contexts enable row level security;

drop policy if exists campaign_recipient_client_contexts_workspace_access
  on public.campaign_recipient_client_contexts;
drop policy if exists campaign_recipient_client_contexts_workspace_read
  on public.campaign_recipient_client_contexts;
create policy campaign_recipient_client_contexts_workspace_read
  on public.campaign_recipient_client_contexts
  for select
  to authenticated
  using (app.has_workspace_access(workspace_id));

drop trigger if exists trg_campaign_recipient_client_contexts_updated_at
  on public.campaign_recipient_client_contexts;
create trigger trg_campaign_recipient_client_contexts_updated_at
  before update on public.campaign_recipient_client_contexts
  for each row execute function app.set_updated_at();

comment on table public.campaign_recipient_client_contexts is
  'Campaign-specific operator context snapshot for inbox bio panes, initially Travio reservations/quote/family data.';
comment on column public.campaign_recipient_client_contexts.family is
  'Sanitized family snapshot. Store child ages/counts only; do not store DOBs or documents.';
comment on column public.campaign_recipient_client_contexts.last_reservations is
  'Sanitized recent reservation summaries for operator context; do not store raw Travio payloads here.';

commit;
