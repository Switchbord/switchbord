-- Unified contact touchpoints timeline (Switchbord-owned source of truth).
--
-- Product: one append-only timeline row per customer interaction across
-- WhatsApp, calls, email, SMS, manual, and system channels. Twenty will later
-- surface Person identity + a read-only widget over this table; the rows live
-- here, not in Twenty.
--
-- Design
-- ------
-- * occurred_at is the business/provider timestamp used for ordering. created_at
--   is audit-only. Inbound webhooks can arrive minutes late, so insertion time
--   must never drive the timeline order.
-- * Append-only: no update/delete path in this slice (FK parents may SET NULL
--   optional pointers when the source row is removed).
-- * body_preview is intentionally short (caller truncates, e.g. ~280 chars) and
--   is PII-bearing; the table inherits workspace RLS.
-- * Dedupe: partial unique index on (workspace_id, channel, external_id) WHERE
--   external_id IS NOT NULL so webhook replay + backfill are idempotent. Rows
--   without an external_id (manual/system notes) may coexist.
-- * Primary read: per-contact newest-first keyset on
--   (workspace_id, contact_id, occurred_at DESC, id DESC).
--
-- Additive, transactional, empty-table indexes (no CREATE INDEX CONCURRENTLY).

begin;

create table if not exists public.contact_touchpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  channel text not null
    check (channel in ('whatsapp', 'call', 'email', 'sms', 'manual', 'system')),
  direction text not null
    check (direction in ('inbound', 'outbound', 'internal')),
  -- Business/provider time — authoritative for timeline ordering.
  occurred_at timestamptz not null,
  summary text null,
  -- Truncated preview only; do not store full message bodies here.
  body_preview text null,
  conversation_id uuid null references public.conversations(id) on delete set null,
  message_id uuid null references public.messages(id) on delete set null,
  call_event_id uuid null references public.call_events(id) on delete set null,
  -- Provider id (e.g. Meta wamid, call_id). When present, participates in dedupe.
  external_id text null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  constraint contact_touchpoints_metadata_object_check
    check (jsonb_typeof(metadata) = 'object')
);

-- Idempotent ingest/backfill: replaying the same provider event cannot double-insert.
create unique index if not exists contact_touchpoints_workspace_channel_external_id_uidx
  on public.contact_touchpoints (workspace_id, channel, external_id)
  where external_id is not null;

-- Primary timeline read: newest-first keyset per contact.
create index if not exists contact_touchpoints_workspace_contact_occurred_at_idx
  on public.contact_touchpoints (workspace_id, contact_id, occurred_at desc, id desc);

-- Optional pointer lookups (hydration / reverse links).
create index if not exists contact_touchpoints_workspace_conversation_idx
  on public.contact_touchpoints (workspace_id, conversation_id)
  where conversation_id is not null;

create index if not exists contact_touchpoints_workspace_message_idx
  on public.contact_touchpoints (workspace_id, message_id)
  where message_id is not null;

create index if not exists contact_touchpoints_workspace_call_event_idx
  on public.contact_touchpoints (workspace_id, call_event_id)
  where call_event_id is not null;

-- ── RLS ──────────────────────────────────────────────────────────────────────
-- Operators can read their workspace timeline; writes go through the service-
-- role admin client (bypasses RLS), matching call_events / template_version_events.
alter table public.contact_touchpoints enable row level security;

drop policy if exists "contact_touchpoints workspace read" on public.contact_touchpoints;
create policy "contact_touchpoints workspace read"
on public.contact_touchpoints
for select
to authenticated
using (app.has_workspace_access(workspace_id));

grant select on public.contact_touchpoints to authenticated;
grant all on public.contact_touchpoints to service_role;

comment on table public.contact_touchpoints is
  'Switchbord-owned unified contact interaction timeline (WhatsApp, call, email, SMS, manual, system). Append-only; ordered by occurred_at (provider time). PII-bearing (summary/body_preview); workspace RLS. Partial unique (workspace_id, channel, external_id) WHERE external_id IS NOT NULL makes backfill and webhook replay idempotent.';

commit;
