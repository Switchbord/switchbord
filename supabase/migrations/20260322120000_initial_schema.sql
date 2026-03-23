begin;

create extension if not exists pgcrypto;
create extension if not exists citext;

create schema if not exists app;

create type public.member_role as enum ('owner', 'admin', 'agent', 'analyst', 'developer', 'viewer');
create type public.opt_in_status as enum ('subscribed', 'unsubscribed', 'pending');
create type public.conversation_status as enum ('open', 'waiting', 'resolved', 'archived');
create type public.message_direction as enum ('inbound', 'outbound', 'system');
create type public.message_status as enum ('draft', 'queued', 'accepted', 'sent', 'delivered', 'read', 'failed');
create type public.service_window_state as enum ('open', 'template_only');
create type public.template_category as enum ('marketing', 'utility', 'authentication');
create type public.template_status as enum ('draft', 'pending_approval', 'approved', 'rejected', 'paused', 'disabled');
create type public.journey_status as enum ('draft', 'active', 'paused', 'archived');
create type public.campaign_status as enum ('draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled', 'failed', 'archived');
create type public.webhook_direction as enum ('inbound', 'outbound');
create type public.webhook_processing_status as enum ('received', 'validated', 'queued', 'processed', 'failed', 'dead_letter');
create type public.outbox_job_status as enum ('pending', 'running', 'completed', 'failed', 'cancelled');
create type public.tag_tone as enum ('neutral', 'success', 'warning', 'danger', 'accent');

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  slug citext not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text not null,
  timezone text not null default 'UTC',
  locale text not null default 'en',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'agent',
  created_at timestamptz not null default timezone('utc', now()),
  primary key (workspace_id, user_id)
);

create table public.channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null default 'meta_whatsapp_cloud' check (provider = 'meta_whatsapp_cloud'),
  waba_id text not null,
  phone_number_id text not null,
  phone_number_e164 text not null,
  display_name text,
  quality_rating text,
  throughput_tier text,
  is_active boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, phone_number_id),
  unique (workspace_id, phone_number_e164)
);

create table public.tags (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  label text not null,
  tone public.tag_tone not null default 'neutral',
  created_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, label)
);

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  external_reference_id text,
  phone_e164 text not null,
  wa_id text,
  name text,
  email text,
  locale text not null default 'en-US',
  subscriber_status public.opt_in_status not null default 'pending',
  total_orders integer not null default 0 check (total_orders >= 0),
  lifetime_value_cents bigint not null default 0 check (lifetime_value_cents >= 0),
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, phone_e164),
  unique (workspace_id, external_reference_id)
);

create table public.contact_tag_links (
  contact_id uuid not null references public.contacts(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  created_at timestamptz not null default timezone('utc', now()),
  primary key (contact_id, tag_id)
);

create table public.templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid references public.channels(id) on delete set null,
  name text not null,
  locale text not null,
  category public.template_category not null,
  status public.template_status not null default 'draft',
  variables text[] not null default '{}',
  preview text not null default '',
  meta_template_id text,
  components jsonb not null default '[]'::jsonb,
  rejection_reason text,
  last_synced_at timestamptz not null default timezone('utc', now()),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, name, locale)
);

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null references public.channels(id) on delete restrict,
  contact_id uuid not null references public.contacts(id) on delete restrict,
  subject text not null default '',
  queue text not null default 'general',
  status public.conversation_status not null default 'open',
  assignee_user_id uuid references auth.users(id) on delete set null,
  unread_count integer not null default 0 check (unread_count >= 0),
  tags text[] not null default '{}',
  service_window_state public.service_window_state not null default 'open',
  service_window_closes_at timestamptz,
  last_message_at timestamptz not null default timezone('utc', now()),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  channel_id uuid not null references public.channels(id) on delete restrict,
  contact_id uuid not null references public.contacts(id) on delete restrict,
  provider_message_id text,
  client_message_id text,
  direction public.message_direction not null,
  status public.message_status not null default 'queued',
  send_mode text not null default 'freeform',
  author_label text not null default 'System',
  body text not null default '',
  template_name text,
  payload jsonb not null default '{}'::jsonb,
  error_code text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, provider_message_id),
  unique (workspace_id, client_message_id)
);

create table public.message_events (
  id bigint generated by default as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  event_type text not null,
  provider_event_id text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, provider_event_id)
);

create table public.journeys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  trigger text not null,
  version integer not null default 1 check (version > 0),
  status public.journey_status not null default 'draft',
  definition jsonb not null default '{}'::jsonb,
  last_published_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, name, version)
);

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null references public.channels(id) on delete restrict,
  name text not null,
  audience text not null default 'all',
  status public.campaign_status not null default 'draft',
  template_id uuid references public.templates(id) on delete set null,
  send_start_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table public.campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete restrict,
  message_id uuid references public.messages(id) on delete set null,
  status public.message_status not null default 'queued',
  error_code text,
  error_message text,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (campaign_id, contact_id)
);

create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete set null,
  channel_id uuid references public.channels(id) on delete set null,
  direction public.webhook_direction not null default 'inbound',
  source text not null default 'meta',
  topic text,
  delivery_id text,
  dedupe_key text,
  signature_header text,
  signature_valid boolean not null default false,
  request_headers jsonb not null default '{}'::jsonb,
  raw_body text,
  payload jsonb not null,
  processing_status public.webhook_processing_status not null default 'received',
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_error text,
  received_at timestamptz not null default timezone('utc', now()),
  processed_at timestamptz,
  dead_letter_at timestamptz,
  unique (source, delivery_id),
  unique (dedupe_key)
);

create table public.outbox_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  job_type text not null,
  status public.outbox_job_status not null default 'pending',
  priority smallint not null default 100 check (priority >= 0),
  scheduled_at timestamptz not null default timezone('utc', now()),
  started_at timestamptz,
  finished_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 10 check (max_attempts > 0),
  dedupe_key text,
  payload jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  last_error text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, dedupe_key)
);

create table public.audit_logs (
  id bigint generated by default as identity primary key,
  workspace_id uuid references public.workspaces(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_type text not null default 'user',
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before_state jsonb not null default '{}'::jsonb,
  after_state jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now())
);

create or replace function app.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

create trigger trg_workspaces_updated_at before update on public.workspaces for each row execute function app.set_updated_at();
create trigger trg_channels_updated_at before update on public.channels for each row execute function app.set_updated_at();
create trigger trg_contacts_updated_at before update on public.contacts for each row execute function app.set_updated_at();
create trigger trg_templates_updated_at before update on public.templates for each row execute function app.set_updated_at();
create trigger trg_conversations_updated_at before update on public.conversations for each row execute function app.set_updated_at();
create trigger trg_messages_updated_at before update on public.messages for each row execute function app.set_updated_at();
create trigger trg_journeys_updated_at before update on public.journeys for each row execute function app.set_updated_at();
create trigger trg_campaigns_updated_at before update on public.campaigns for each row execute function app.set_updated_at();
create trigger trg_campaign_recipients_updated_at before update on public.campaign_recipients for each row execute function app.set_updated_at();
create trigger trg_outbox_jobs_updated_at before update on public.outbox_jobs for each row execute function app.set_updated_at();

create index idx_workspace_members_user on public.workspace_members(user_id);
create index idx_channels_workspace_active on public.channels(workspace_id, is_active);
create index idx_contacts_workspace_status on public.contacts(workspace_id, subscriber_status);
create index idx_contacts_workspace_last_inbound on public.contacts(workspace_id, last_inbound_at desc);
create index idx_contact_tag_links_tag on public.contact_tag_links(tag_id);
create index idx_templates_workspace_status on public.templates(workspace_id, status);
create index idx_conversations_workspace_status on public.conversations(workspace_id, status);
create index idx_conversations_assignee on public.conversations(workspace_id, assignee_user_id);
create index idx_conversations_last_message on public.conversations(workspace_id, last_message_at desc);
create index idx_messages_conversation_created on public.messages(conversation_id, created_at desc);
create index idx_messages_workspace_status on public.messages(workspace_id, status, created_at desc);
create index idx_message_events_message on public.message_events(message_id, created_at desc);
create index idx_campaigns_workspace_status on public.campaigns(workspace_id, status);
create index idx_campaign_recipients_campaign_status on public.campaign_recipients(campaign_id, status);
create index idx_webhook_events_status_received on public.webhook_events(processing_status, received_at);
create index idx_webhook_events_workspace_received on public.webhook_events(workspace_id, received_at desc);
create index idx_webhook_events_payload_gin on public.webhook_events using gin(payload);
create index idx_outbox_jobs_status_schedule on public.outbox_jobs(status, scheduled_at, priority);
create index idx_audit_logs_workspace_created on public.audit_logs(workspace_id, created_at desc);

insert into public.workspaces (slug, name)
values ('default', 'Default Workspace')
on conflict (slug) do nothing;

commit;
