-- BORD-602: website widget visitor identity, signed login, session resume, and contact merge suggestions.

-- Allow workspace-managed widget identity signing secrets in Vault bindings.
alter table app_private.workspace_secret_bindings
  drop constraint if exists workspace_secret_bindings_secret_kind_check;

alter table app_private.workspace_secret_bindings
  add constraint workspace_secret_bindings_secret_kind_check check (
    secret_kind in (
      'meta-access-token',
      'webhook-signing-secret',
      'meta-verify-token',
      'openai-api-key',
      'anthropic-api-key',
      'openrouter-api-key',
      'elevenlabs-api-key',
      'groq-api-key',
      'widget-identity-secret'
    )
  );

alter table public.website_widget_channels
  add column if not exists identity_mode text not null default 'off',
  add column if not exists identity_required boolean not null default false,
  add column if not exists identity_issuer text,
  add column if not exists identity_audience text,
  add column if not exists identity_token_ttl_seconds integer not null default 900;

alter table public.website_widget_channels
  drop constraint if exists website_widget_channels_identity_mode_check;

alter table public.website_widget_channels
  add constraint website_widget_channels_identity_mode_check
    check (identity_mode in ('off', 'signed_hmac', 'signed_jwt'));

alter table public.website_widget_channels
  drop constraint if exists website_widget_channels_identity_ttl_check;

alter table public.website_widget_channels
  add constraint website_widget_channels_identity_ttl_check
    check (identity_token_ttl_seconds between 60 and 86400);

alter table public.website_widget_visitors
  add column if not exists anonymous_id text,
  add column if not exists verified_external_id text,
  add column if not exists identity_state text not null default 'anonymous',
  add column if not exists identity_verified_at timestamptz,
  add column if not exists identity_last_seen_at timestamptz,
  add column if not exists verified_email text,
  add column if not exists verified_phone_e164 text,
  add column if not exists verified_name text,
  add column if not exists verified_locale text,
  add column if not exists verified_avatar_url text,
  add column if not exists verified_custom_fields jsonb not null default '{}'::jsonb,
  add column if not exists attributes jsonb not null default '{}'::jsonb,
  add column if not exists contact_id uuid references public.contacts(id) on delete set null;

alter table public.website_widget_visitors
  drop constraint if exists website_widget_visitors_identity_state_check;

alter table public.website_widget_visitors
  add constraint website_widget_visitors_identity_state_check
    check (identity_state in ('anonymous', 'claimed', 'verified'));

create unique index if not exists website_widget_visitors_anonymous_identity_key
  on public.website_widget_visitors(workspace_id, channel_id, anonymous_id)
  where anonymous_id is not null;

create unique index if not exists website_widget_visitors_verified_identity_key
  on public.website_widget_visitors(workspace_id, channel_id, verified_external_id)
  where verified_external_id is not null;

create index if not exists website_widget_visitors_contact_idx
  on public.website_widget_visitors(workspace_id, channel_id, contact_id)
  where contact_id is not null;

create index if not exists contacts_workspace_lower_email_idx
  on public.contacts(workspace_id, lower(email))
  where email is not null;

create table if not exists public.contact_merge_suggestions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source_contact_id uuid not null references public.contacts(id) on delete cascade,
  target_contact_id uuid not null references public.contacts(id) on delete cascade,
  source text not null default 'website_widget_identity',
  reason text not null,
  confidence numeric(4,3) not null default 0.900,
  evidence jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  proposed_at timestamptz not null default timezone('utc', now()),
  resolved_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint contact_merge_suggestions_distinct_contacts_check check (source_contact_id <> target_contact_id),
  constraint contact_merge_suggestions_reason_check check (reason in ('email', 'phone', 'external_reference_id', 'widget_verified_external_id')),
  constraint contact_merge_suggestions_status_check check (status in ('pending', 'accepted', 'dismissed', 'superseded'))
);

create unique index if not exists contact_merge_suggestions_pending_key
  on public.contact_merge_suggestions(workspace_id, source_contact_id, target_contact_id, reason)
  where status = 'pending';

alter table public.contact_merge_suggestions enable row level security;

drop policy if exists contact_merge_suggestions_workspace_access on public.contact_merge_suggestions;
create policy contact_merge_suggestions_workspace_access
  on public.contact_merge_suggestions
  for all
  using (app.has_workspace_access(workspace_id))
  with check (app.has_workspace_access(workspace_id));

comment on column public.website_widget_visitors.external_visitor_id is
  'Legacy/browser-supplied widget visitor identifier. It is unverified and must not overwrite verified identity fields.';
comment on column public.website_widget_visitors.verified_external_id is
  'Server-signed customer identity subject/external id for this widget channel.';
comment on table public.contact_merge_suggestions is
  'Non-destructive suggestions for merging contacts that appear to match verified website-widget identities.';
