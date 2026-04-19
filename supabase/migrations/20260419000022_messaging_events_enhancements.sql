-- BORD-216: Messaging events enhancements
-- Adds analytics-oriented columns to messaging_events for observability dashboards.
-- If the table doesn't exist, creates it. If it does, adds missing columns/indexes.

-- ═══════════════════════════════════════════════════════════════════
-- messaging_events enhancements (table already exists from 20260419000002)
-- ═══════════════════════════════════════════════════════════════════

-- Add conversation_id
alter table public.messaging_events
  add column if not exists conversation_id uuid;

-- Add contact_id
alter table public.messaging_events
  add column if not exists contact_id uuid;

-- Add direction ('inbound' | 'outbound')
alter table public.messaging_events
  add column if not exists direction text not null default 'inbound';

-- Add channel (default 'whatsapp')
alter table public.messaging_events
  add column if not exists channel text not null default 'whatsapp';

-- Add template_id
alter table public.messaging_events
  add column if not exists template_id uuid;

-- Add campaign_id
alter table public.messaging_events
  add column if not exists campaign_id uuid;

-- Add operator_user_id (who handled/sent the message)
alter table public.messaging_events
  add column if not exists operator_user_id uuid;

-- Add body_preview (truncated message body for quick scanning)
alter table public.messaging_events
  add column if not exists body_preview text;

-- Add metadata (structured metadata, distinct from payload)
alter table public.messaging_events
  add column if not exists metadata jsonb not null default '{}';

-- Add occurred_at (event-time column for time-series queries)
alter table public.messaging_events
  add column if not exists occurred_at timestamptz not null default now();

-- Backfill occurred_at from created_at
update public.messaging_events
  set occurred_at = created_at
  where occurred_at = '1970-01-01 00:00:00+00'
    and created_at is not null;

-- ═══════════════════════════════════════════════════════════════════
-- Indexes per spec
-- ═══════════════════════════════════════════════════════════════════

create index if not exists idx_messaging_events_workspace_occurred
  on public.messaging_events(workspace_id, occurred_at desc);
create index if not exists idx_messaging_events_workspace_direction
  on public.messaging_events(workspace_id, direction);
create index if not exists idx_messaging_events_workspace_event_type
  on public.messaging_events(workspace_id, event_type);
create index if not exists idx_messaging_events_workspace_campaign
  on public.messaging_events(workspace_id, campaign_id)
  where campaign_id is not null;

-- ═══════════════════════════════════════════════════════════════════
-- RLS policies
-- ═══════════════════════════════════════════════════════════════════

alter table public.messaging_events enable row level security;

-- Workspace members can read their workspace's messaging events
create policy "Workspace members can read messaging events"
  on public.messaging_events for select
  to authenticated
  using (workspace_id in (
    select ws.id from public.workspaces ws
    inner join public.workspace_members wm on wm.workspace_id = ws.id
    where wm.user_id = auth.uid()
  ));

-- Service role can insert messaging events
create policy "Service role can insert messaging events"
  on public.messaging_events for insert
  to service_role
  with check (true);

-- Service role can update messaging events
create policy "Service role can update messaging events"
  on public.messaging_events for update
  to service_role
  using (true)
  with check (true);

-- ═══════════════════════════════════════════════════════════════════
-- Column comments
-- ═══════════════════════════════════════════════════════════════════

comment on column public.messaging_events.conversation_id is 'BORD-216: Associated conversation';
comment on column public.messaging_events.contact_id is 'BORD-216: Associated contact';
comment on column public.messaging_events.direction is 'BORD-216: Message direction (inbound | outbound)';
comment on column public.messaging_events.channel is 'BORD-216: Messaging channel (whatsapp, sms, etc.)';
comment on column public.messaging_events.template_id is 'BORD-216: WhatsApp template used, if any';
comment on column public.messaging_events.campaign_id is 'BORD-216: Campaign this event belongs to';
comment on column public.messaging_events.operator_user_id is 'BORD-216: Human operator who handled/sent the message';
comment on column public.messaging_events.body_preview is 'BORD-216: Truncated message body for quick scanning';
comment on column public.messaging_events.metadata is 'BORD-216: Structured metadata for the event';
comment on column public.messaging_events.occurred_at is 'BORD-216: Timestamp when the event occurred';
