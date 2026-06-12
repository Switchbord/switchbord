begin;

-- Server-only, contact-level travel/customer context snapshots sourced from
-- UDB (Travio) plus Switchbord Flow events and metadata. The raw JSONB carries
-- bounded but customer-derived signals (family composition, child ages, prior
-- destinations, historical spend), so — exactly like
-- campaign_recipient_client_contexts — authenticated/anon clients must NEVER
-- select this table directly. App routes expose only the sanitized GB travel
-- context DTO, behind the GB Travio workspace gate, and only for the selected
-- conversation. Document numbers, tax codes, full addresses, and unmasked phone
-- numbers must never be written here.
create table if not exists public.contact_travel_context_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  provider text not null default 'travio_udb',
  client_master_data_id text,
  version text not null default 'gb_travel_context_v1',
  context jsonb not null default '{}'::jsonb,
  source_hash text,
  data_freshness text,
  loaded_at timestamptz,
  snapshot_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint contact_travel_context_snapshots_version_check
    check (char_length(version) <= 64),
  constraint contact_travel_context_snapshots_provider_check
    check (char_length(provider) <= 64),
  constraint contact_travel_context_snapshots_client_master_data_id_check
    check (client_master_data_id is null or char_length(client_master_data_id) <= 128),
  constraint contact_travel_context_snapshots_source_hash_check
    check (source_hash is null or char_length(source_hash) <= 128),
  constraint contact_travel_context_snapshots_data_freshness_check
    check (data_freshness is null or char_length(data_freshness) <= 64),
  constraint contact_travel_context_snapshots_context_object_check
    check (jsonb_typeof(context) = 'object'),
  -- Hard ceiling so a misbehaving loader cannot stuff raw UDB rows into the
  -- snapshot. The bounded gb_travel_context_v1 summary is comfortably under 16KB.
  constraint contact_travel_context_snapshots_context_size_check
    check (pg_column_size(context) <= 16384)
);

-- One current snapshot per contact per workspace; loader upserts on this key.
create unique index if not exists contact_travel_context_snapshots_contact_uidx
  on public.contact_travel_context_snapshots (workspace_id, contact_id);

create index if not exists contact_travel_context_snapshots_contact_freshness_idx
  on public.contact_travel_context_snapshots (workspace_id, contact_id, snapshot_at desc);

-- Composite FK so the workspace_id on the snapshot must match the contact's
-- workspace_id. Plain UUID FKs prove the contact exists but not that it belongs
-- to the same tenant; this makes the tenant boundary explicit (mirrors the
-- campaign_recipient_client_contexts hardening).
create unique index if not exists contacts_workspace_id_id_uidx
  on public.contacts (workspace_id, id);

alter table public.contact_travel_context_snapshots
  drop constraint if exists contact_travel_context_snapshots_contact_workspace_fk;

alter table public.contact_travel_context_snapshots
  add constraint contact_travel_context_snapshots_contact_workspace_fk
    foreign key (workspace_id, contact_id)
    references public.contacts(workspace_id, id)
    on delete cascade;

alter table public.contact_travel_context_snapshots enable row level security;

-- Server-role-only: no anon/authenticated grants and no permissive policy, so
-- the only access path is the service role used by server-side adapters.
drop policy if exists contact_travel_context_snapshots_workspace_access
  on public.contact_travel_context_snapshots;
drop policy if exists contact_travel_context_snapshots_workspace_read
  on public.contact_travel_context_snapshots;
revoke all on table public.contact_travel_context_snapshots from anon;
revoke all on table public.contact_travel_context_snapshots from authenticated;

drop trigger if exists trg_contact_travel_context_snapshots_updated_at
  on public.contact_travel_context_snapshots;
create trigger trg_contact_travel_context_snapshots_updated_at
  before update on public.contact_travel_context_snapshots
  for each row execute function app.set_updated_at();

comment on table public.contact_travel_context_snapshots is
  'Server-only contact-level GB travel/customer context snapshots (gb_travel_context_v1). Raw JSONB is not directly selectable by authenticated clients; app routes expose only the sanitized travel-context DTO for the selected conversation behind the GB Travio workspace gate. No document numbers, tax codes, full addresses, or unmasked phone numbers may be stored.';
comment on column public.contact_travel_context_snapshots.context is
  'Bounded gb_travel_context_v1 summary: party composition + child ages, destination history/preferences, recent quotes, last confirmed trip, and budget proxies. Never raw UDB/Flow payloads.';

commit;
