begin;

-- BORD-404: First-class storage for click-to-WhatsApp referral attribution.
-- Raw Meta payloads remain on messages.payload.referral; this table stores the
-- normalized first-touch fields we can analyze before Marketing API enrichment
-- is available.
create table if not exists public.conversation_attributions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  first_message_id uuid references public.messages(id) on delete set null,
  provider text not null default 'meta_whatsapp_cloud',
  source_type text,
  source_id text,
  source_url text,
  headline text,
  media_type text,
  ad_body_hash text,
  ad_body_preview text,
  image_url text,
  welcome_message_text text,
  url_params jsonb not null default '{}'::jsonb,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  fbclid text,
  raw_referral jsonb not null default '{}'::jsonb,
  enrichment_status text not null default 'pending',
  meta_ad_id text,
  meta_ad_name text,
  meta_adset_id text,
  meta_adset_name text,
  meta_campaign_id text,
  meta_campaign_name text,
  creative_id text,
  creative_name text,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint conversation_attributions_provider_source_check
    check (provider <> ''),
  constraint conversation_attributions_enrichment_status_check
    check (enrichment_status in ('pending', 'enriched', 'failed', 'unavailable'))
);

create unique index if not exists conversation_attributions_first_touch_uidx
  on public.conversation_attributions (workspace_id, conversation_id, provider, source_id, first_message_id);

create index if not exists conversation_attributions_workspace_source_idx
  on public.conversation_attributions (workspace_id, provider, source_type, source_id, first_seen_at desc);

create index if not exists conversation_attributions_workspace_conversation_idx
  on public.conversation_attributions (workspace_id, conversation_id, first_seen_at desc);

alter table public.conversation_attributions enable row level security;

drop policy if exists conversation_attributions_workspace_access on public.conversation_attributions;
create policy conversation_attributions_workspace_access
  on public.conversation_attributions
  for all
  using (app.has_workspace_access(workspace_id))
  with check (app.has_workspace_access(workspace_id));

comment on table public.conversation_attributions is
  'BORD-404: normalized first-touch Meta click-to-WhatsApp referral attribution for analytics and later Marketing API enrichment.';
comment on column public.conversation_attributions.source_id is
  'Opaque Meta referral source_id from messages[0].referral; not guaranteed to be a readable ad_id until Marketing API enrichment succeeds.';
comment on column public.conversation_attributions.raw_referral is
  'Raw messages[0].referral JSON for audit/debugging; raw webhook payload remains on messages.payload.referral.';

commit;
