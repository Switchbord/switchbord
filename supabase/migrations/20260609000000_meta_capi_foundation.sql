begin;

-- 1) Extend CTWA attribution with channel and click id.
alter table public.conversation_attributions
  add column if not exists channel_id uuid references public.channels(id) on delete set null,
  add column if not exists ctwa_clid text,
  add column if not exists wa_id text;

create index if not exists conversation_attributions_workspace_channel_idx
  on public.conversation_attributions (workspace_id, channel_id, first_seen_at desc)
  where channel_id is not null;

create index if not exists conversation_attributions_ctwa_clid_idx
  on public.conversation_attributions (workspace_id, ctwa_clid)
  where ctwa_clid is not null;

comment on column public.conversation_attributions.ctwa_clid is
  'Meta Click-to-WhatsApp click id from messages[].referral.ctwa_clid. Required for Business Messaging CAPI CTWA attribution.';
comment on column public.conversation_attributions.channel_id is
  'Workspace channel that received the CTWA referral. Used to resolve tenant-safe CAPI dataset bindings.';
comment on column public.conversation_attributions.wa_id is
  'WhatsApp wa_id observed on the inbound referral message for hashed user_data derivation.';

-- Keep redundant channel_id tenant-safe. Some historical attribution rows are
-- channel-less, so the new column remains nullable; whenever present it must
-- belong to the same workspace.
create unique index if not exists channels_workspace_id_id_uidx
  on public.channels (workspace_id, id);

alter table public.conversation_attributions
  drop constraint if exists conversation_attributions_channel_workspace_fk;

alter table public.conversation_attributions
  add constraint conversation_attributions_channel_workspace_fk
    foreign key (workspace_id, channel_id)
    references public.channels(workspace_id, id)
    on delete set null (channel_id);

-- 2) Channel-level CAPI dataset binding.
create table if not exists public.channel_meta_capi_bindings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null references public.channels(id) on delete cascade,
  provider_account_id uuid references public.whatsapp_provider_accounts(id) on delete set null,
  provider text not null default 'meta_whatsapp_cloud' check (provider = 'meta_whatsapp_cloud'),
  dataset_id text not null check (length(btrim(dataset_id)) > 0),
  page_id text,
  waba_id text,
  phone_number_id text,
  event_source_url text,
  test_event_code text,
  enabled boolean not null default false,
  dry_run boolean not null default true,
  allowed_event_names text[] not null default array['Lead','QuoteRequested','Purchase'],
  last_verified_at timestamptz,
  health_status text not null default 'not_verified' check (health_status in ('not_verified','ok','failing','disabled')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, channel_id)
);

create index if not exists channel_meta_capi_bindings_workspace_enabled_idx
  on public.channel_meta_capi_bindings (workspace_id, enabled);

create index if not exists channel_meta_capi_bindings_provider_account_idx
  on public.channel_meta_capi_bindings (workspace_id, provider_account_id)
  where provider_account_id is not null;

alter table public.channel_meta_capi_bindings
  drop constraint if exists channel_meta_capi_bindings_channel_workspace_fk;

alter table public.channel_meta_capi_bindings
  add constraint channel_meta_capi_bindings_channel_workspace_fk
    foreign key (workspace_id, channel_id)
    references public.channels(workspace_id, id)
    on delete cascade;

create unique index if not exists whatsapp_provider_accounts_workspace_id_id_uidx
  on public.whatsapp_provider_accounts (workspace_id, id);

alter table public.channel_meta_capi_bindings
  drop constraint if exists channel_meta_capi_bindings_provider_account_workspace_fk;

alter table public.channel_meta_capi_bindings
  add constraint channel_meta_capi_bindings_provider_account_workspace_fk
    foreign key (workspace_id, provider_account_id)
    references public.whatsapp_provider_accounts(workspace_id, id)
    on delete set null (provider_account_id);

alter table public.channel_meta_capi_bindings enable row level security;

drop policy if exists channel_meta_capi_bindings_workspace_access on public.channel_meta_capi_bindings;
create policy channel_meta_capi_bindings_workspace_access
  on public.channel_meta_capi_bindings
  for select
  using (app.has_workspace_access(workspace_id));

comment on table public.channel_meta_capi_bindings is
  'Channel-scoped Meta Business Messaging Conversions API dataset binding. Disabled/dry-run by default until Events Manager test-event verification passes.';
comment on column public.channel_meta_capi_bindings.dataset_id is
  'Meta dataset/pixel id whose /events endpoint receives business_messaging CAPI events.';
comment on column public.channel_meta_capi_bindings.test_event_code is
  'Optional Events Manager test_event_code. Used only in test/dry-run rollout paths.';

-- 3) Durable CAPI event ledger.
create table if not exists public.meta_capi_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid references public.channels(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  attribution_id uuid references public.conversation_attributions(id) on delete set null,
  dataset_id text not null check (length(btrim(dataset_id)) > 0),
  event_name text not null check (event_name in ('Lead','QuoteRequested','Purchase','QualifiedLead')),
  event_time timestamptz not null,
  event_id text not null,
  action_source text not null default 'business_messaging' check (action_source = 'business_messaging'),
  messaging_channel text not null default 'whatsapp' check (messaging_channel = 'whatsapp'),
  user_data jsonb not null default '{}'::jsonb,
  custom_data jsonb not null default '{}'::jsonb,
  payload_hash text,
  status text not null default 'pending' check (status in ('pending','sent','failed','suppressed','dry_run')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts > 0),
  next_retry_at timestamptz,
  sent_at timestamptz,
  last_error text,
  meta_response jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, event_id)
);

create index if not exists meta_capi_events_pending_idx
  on public.meta_capi_events (status, next_retry_at, created_at)
  where status in ('pending','failed');

create index if not exists meta_capi_events_workspace_event_idx
  on public.meta_capi_events (workspace_id, event_name, created_at desc);

create index if not exists meta_capi_events_attribution_idx
  on public.meta_capi_events (workspace_id, attribution_id, event_name)
  where attribution_id is not null;

-- Keep every redundant tenant reference tenant-safe. The plain id FKs above
-- preserve existing cascade semantics; these composite constraints prevent a
-- service-role bug from writing an event whose workspace_id does not match the
-- referenced contact/conversation/attribution/channel.
create unique index if not exists contacts_workspace_id_id_uidx
  on public.contacts (workspace_id, id);

create unique index if not exists conversations_workspace_id_id_unique
  on public.conversations (workspace_id, id);

create unique index if not exists conversation_attributions_workspace_id_id_uidx
  on public.conversation_attributions (workspace_id, id);

alter table public.meta_capi_events
  drop constraint if exists meta_capi_events_channel_workspace_fk;

alter table public.meta_capi_events
  add constraint meta_capi_events_channel_workspace_fk
    foreign key (workspace_id, channel_id)
    references public.channels(workspace_id, id)
    on delete set null (channel_id);

alter table public.meta_capi_events
  drop constraint if exists meta_capi_events_contact_workspace_fk;

alter table public.meta_capi_events
  add constraint meta_capi_events_contact_workspace_fk
    foreign key (workspace_id, contact_id)
    references public.contacts(workspace_id, id)
    on delete set null (contact_id);

alter table public.meta_capi_events
  drop constraint if exists meta_capi_events_conversation_workspace_fk;

alter table public.meta_capi_events
  add constraint meta_capi_events_conversation_workspace_fk
    foreign key (workspace_id, conversation_id)
    references public.conversations(workspace_id, id)
    on delete set null (conversation_id);

alter table public.meta_capi_events
  drop constraint if exists meta_capi_events_attribution_workspace_fk;

alter table public.meta_capi_events
  add constraint meta_capi_events_attribution_workspace_fk
    foreign key (workspace_id, attribution_id)
    references public.conversation_attributions(workspace_id, id)
    on delete set null (attribution_id);

alter table public.meta_capi_events enable row level security;

drop policy if exists meta_capi_events_workspace_access on public.meta_capi_events;
create policy meta_capi_events_workspace_access
  on public.meta_capi_events
  for select
  using (app.has_workspace_access(workspace_id));

comment on table public.meta_capi_events is
  'Durable tenant-scoped ledger for Meta Business Messaging CAPI events generated from CTWA attribution and real reservation outcomes.';
comment on column public.meta_capi_events.user_data is
  'Meta CAPI user_data. Store only allowed identifiers such as ctwa_clid, page_id, and normalized SHA-256 hashes.';
comment on column public.meta_capi_events.custom_data is
  'Event-specific custom_data such as value, currency, reservation IDs, and safe travel metadata.';

drop trigger if exists trg_channel_meta_capi_bindings_updated_at
  on public.channel_meta_capi_bindings;
create trigger trg_channel_meta_capi_bindings_updated_at
  before update on public.channel_meta_capi_bindings
  for each row execute function app.set_updated_at();

drop trigger if exists trg_meta_capi_events_updated_at
  on public.meta_capi_events;
create trigger trg_meta_capi_events_updated_at
  before update on public.meta_capi_events
  for each row execute function app.set_updated_at();

commit;
