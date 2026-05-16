begin;

create table if not exists public.campaign_recipient_client_contexts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  campaign_recipient_id uuid not null references public.campaign_recipients(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  provider text not null default 'travio',
  travio_pratica_id text,
  travio_pratica_ids jsonb not null default '[]'::jsonb,
  source text not null default 'identity_resolution',
  source_import_id text,
  snapshot_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint campaign_recipient_client_contexts_travio_pratica_id_check
    check (travio_pratica_id is null or travio_pratica_id ~ '^[0-9]{1,32}$'),
  constraint campaign_recipient_client_contexts_travio_pratica_ids_array_check
    check (jsonb_typeof(travio_pratica_ids) = 'array'),
  constraint campaign_recipient_client_contexts_travio_pratica_ids_size_check
    check (jsonb_array_length(travio_pratica_ids) <= 20),
  constraint campaign_recipient_client_contexts_source_length_check
    check (char_length(source) <= 64),
  constraint campaign_recipient_client_contexts_source_import_id_length_check
    check (source_import_id is null or char_length(source_import_id) <= 128)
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
revoke all on table public.campaign_recipient_client_contexts from anon;
revoke all on table public.campaign_recipient_client_contexts from authenticated;

drop trigger if exists trg_campaign_recipient_client_contexts_updated_at
  on public.campaign_recipient_client_contexts;
create trigger trg_campaign_recipient_client_contexts_updated_at
  before update on public.campaign_recipient_client_contexts
  for each row execute function app.set_updated_at();

comment on table public.campaign_recipient_client_contexts is
  'Server-only campaign-specific Travio practice-link source for GB inbox bio panes. Stores only numeric practice IDs and importer metadata.';
comment on column public.campaign_recipient_client_contexts.travio_pratica_ids is
  'Identity-resolution supplied list of numeric Travio practice IDs for the same physical person. No family, DOB, price, resort, or reservation payloads belong here.';

commit;
