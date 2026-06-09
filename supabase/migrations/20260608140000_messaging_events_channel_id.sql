-- BORD-848: Add per-channel channel_id column to messaging_events and backfill.
--
-- messaging_events does NOT have a message_id column. Rows link to the domain
-- via:
--   * conversation_id (uuid) -> public.conversations.channel_id
--   * entity_id (text) which, when entity_type = 'message', holds public.messages.id
-- We backfill from both paths: conversation_id first (covers all rows that have a
-- conversation), then message-entity rows whose entity_id casts to a valid message id.

begin;

-- Per-channel FK column
alter table public.messaging_events
  add column if not exists channel_id uuid references public.channels(id) on delete set null;

-- Hot-path index for workspace + channel time-series queries.
-- occurred_at is the canonical event-time column; created_at is the row-insert
-- time the /insights observability helpers (getMessagingFunnel/getMessagingTrend)
-- actually filter+order on. Index BOTH so channel-scoped queries on either key
-- can use an index instead of scanning the workspace+channel partition.
create index if not exists messaging_events_workspace_channel_idx
  on public.messaging_events (workspace_id, channel_id, occurred_at desc);

create index if not exists messaging_events_workspace_channel_created_idx
  on public.messaging_events (workspace_id, channel_id, created_at desc);

-- Backfill via conversation_id -> conversations.channel_id
update public.messaging_events me
  set channel_id = c.channel_id
  from public.conversations c
  where me.channel_id is null
    and me.conversation_id = c.id
    and c.channel_id is not null;

-- Backfill remaining message-entity rows via entity_id -> messages.channel_id.
-- entity_id is text; only rows whose value is a valid uuid can join.
update public.messaging_events me
  set channel_id = m.channel_id
  from public.messages m
  where me.channel_id is null
    and me.entity_type = 'message'
    and me.entity_id ~ '^[0-9a-fA-F-]{36}$'
    and me.entity_id::uuid = m.id
    and m.channel_id is not null;

comment on column public.messaging_events.channel_id is 'BORD-848: Per-channel FK (public.channels) for channel-scoped analytics; backfilled from conversations/messages';

commit;
