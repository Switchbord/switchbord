-- BORD-596: Website Widget channel foundation
-- Adds a provider-neutral channel foundation for first-party website chat
-- widgets without overloading WhatsApp/WABA/phone-number fields.

begin;

-- Existing channels were created under a WhatsApp-only check constraint and
-- NOT NULL WhatsApp identifiers. Website widgets are real channels but do not
-- have WABA or phone-number identity.
alter table public.channels
  drop constraint if exists channels_provider_check;

alter table public.channels
  add constraint channels_provider_check
  check (provider in ('meta_whatsapp_cloud', 'website_widget'));

alter table public.channels
  alter column waba_id drop not null,
  alter column phone_number_id drop not null,
  alter column phone_number_e164 drop not null;

-- Keep the existing `(workspace_id, phone_number_id)` and
-- `(workspace_id, phone_number_e164)` unique constraints in place. They are
-- still the ON CONFLICT arbiters for WhatsApp upserts in webhook/default-channel
-- paths, and nullable widget rows do not conflict under Postgres unique-null
-- semantics.

create unique index if not exists channels_id_workspace_provider_idx
  on public.channels (id, workspace_id, provider);

alter table public.channels
  drop constraint if exists channels_provider_required_identity_check;

alter table public.channels
  add constraint channels_provider_required_identity_check
  check (
    (
      provider = 'meta_whatsapp_cloud'
      and nullif(btrim(coalesce(waba_id, '')), '') is not null
      and nullif(btrim(coalesce(phone_number_id, '')), '') is not null
      and nullif(btrim(coalesce(phone_number_e164, '')), '') is not null
    )
    or
    (
      provider = 'website_widget'
      and waba_id is null
      and phone_number_id is null
      and phone_number_e164 is null
    )
  );

create table if not exists public.website_widget_channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null,
  provider text not null default 'website_widget',
  slug text not null,
  is_enabled boolean not null default true,
  allowed_origins text[] not null default '{}'::text[],
  theme jsonb not null default '{}'::jsonb,
  settings jsonb not null default '{}'::jsonb,
  forms jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint website_widget_channels_slug_format_check
    check (slug ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  constraint website_widget_channels_allowed_origins_not_null_check
    check (array_position(allowed_origins, null) is null),
  constraint website_widget_channels_channel_id_key unique (channel_id),
  constraint website_widget_channels_channel_provider_fkey
    foreign key (channel_id, workspace_id, provider)
    references public.channels(id, workspace_id, provider)
    on delete cascade,
  constraint website_widget_channels_provider_check
    check (provider = 'website_widget')
);

create unique index if not exists website_widget_channels_slug_key
  on public.website_widget_channels (slug);

create index if not exists website_widget_channels_workspace_idx
  on public.website_widget_channels (workspace_id);

create index if not exists website_widget_channels_enabled_idx
  on public.website_widget_channels (workspace_id, is_enabled);

alter table public.website_widget_channels enable row level security;

create policy "website widget channels workspace access"
on public.website_widget_channels
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

comment on table public.website_widget_channels is
  'BORD-596: Workspace-scoped configuration for first-party website chat widget channels.';

commit;
