-- v0.18.205: conversations.inbox_sort_at, an inbox sort key that campaign
-- (broadcast) sends never advance.
--
-- MANUAL ROLLOUT (owner; nothing here is applied automatically). See the PR.
--   1. Apply this migration, then 20261128010100_conversations_inbox_sort_at_indexes.sql
--      (non-transactional: CREATE INDEX CONCURRENTLY).
--   2. Turn the trigger on:
--        update public.inbox_sort_settings set trigger_enabled = true, updated_at = now();
--   3. Backfill existing conversations, from psql in autocommit mode, with
--      realtime capture off (public.realtime_capture_settings.enabled = false,
--      today's setting; with capture on, every changed conversation records
--      a conversation.updated change and each batch holds the workspace
--      capture counter rows until it commits):
--
--        do $$
--        declare v_after uuid; v_next uuid;
--        begin
--          loop
--            v_next := public.backfill_conversation_inbox_sort_at(v_after, 1000);
--            exit when v_next is null;
--            v_after := v_next;
--            commit;
--          end loop;
--        end $$;
--
--      Where a session cannot COMMIT inside DO (some SQL editors wrap the
--      script in one transaction), call
--      `select public.backfill_conversation_inbox_sort_at(<last id or null>, 1000);`
--      repeatedly, passing the returned id, until it returns null.
--   4. Set INBOX_SORT_KEY=inbox_sort_at on the app (and on the worker once it
--      runs this release) and redeploy.
--   Until step 4 the app never reads the column and orders the inbox exactly
--   as before; until step 2 the trigger does nothing (no write cost).
--   Rollback: unset INBOX_SORT_KEY, then
--     update public.inbox_sort_settings set trigger_enabled = false, updated_at = now();
--   and, to remove the trigger entirely,
--     drop trigger if exists trg_messages_advance_inbox_sort_at on public.messages;
--   Turning the trigger off again later needs the backfill re-run before the
--   flag is set again.
--
-- What it does
--   * inbox_sort_at is the created_at of the conversation's latest message
--     that is NOT a campaign send. NULL = no such message yet (for example a
--     conversation created by a campaign send).
--   * trg_messages_advance_inbox_sort_at (AFTER INSERT on messages, deferred
--     to COMMIT, gated by inbox_sort_settings.trigger_enabled) advances it,
--     whichever worker image writes the messages: no worker deploy needed.
--     It never moves the key backwards, and its UPDATE matches no row when
--     the writer already set the key in its own conversation update (the
--     inbound path does from this release on), so it adds no write there.
--   * A campaign send is a message written by campaign dispatch
--     (dispatchCampaignInSupabase): outbound with client_message_id
--     'campaign-recipient:<recipient id>' or, before that id existed (shipped
--     in v0.13.1, 2026-04-30), an outbound template with author_label
--     'Campaign'. The legacy author match only applies to messages created
--     before 2026-05-15, so a 1:1 send by an operator named "Campaign" is
--     never taken for a campaign. Keep app.is_campaign_send_message in sync
--     with isCampaignSendMessage in packages/domain/src/inbox-campaign-sends.ts.
--   * last_message_at is unchanged: it stays the time of the last message of
--     any kind, used for display and the 24h service window.
--   * list_filtered_conversation_ids_by_inbox_sort: the label/assignee
--     variant of list_filtered_conversation_ids for the two-tier order.
--
-- Locks: one short transaction with catalog changes only. It takes
-- SHARE ROW EXCLUSIVE on messages first (message inserts wait), then, only
-- when the column is missing, ACCESS EXCLUSIVE on conversations for ADD
-- COLUMN (no default: no table rewrite). messages before conversations is the
-- order the app's own transactions take them (insert a message, then update
-- its conversation), so the migration cannot deadlock with a send. The
-- indexes are built in the next, non-transactional migration with
-- CREATE INDEX CONCURRENTLY. lock_timeout makes this fail fast (re-run it)
-- instead of queueing behind long transactions.

begin;

set local lock_timeout = '3s';

lock table public.messages in share row exclusive mode;

-- ─── Kill switch ────────────────────────────────────────────────────────────

create table if not exists public.inbox_sort_settings (
  id boolean primary key default true check (id),
  trigger_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.inbox_sort_settings (id, trigger_enabled)
values (true, false)
on conflict (id) do nothing;

alter table public.inbox_sort_settings enable row level security;
revoke all on table public.inbox_sort_settings from public, anon, authenticated;
grant select on table public.inbox_sort_settings to service_role;

comment on table public.inbox_sort_settings is
  'v0.18.205: single-row switch for trg_messages_advance_inbox_sort_at. trigger_enabled = false (default): the trigger returns at its first statement.';

-- ─── Column ─────────────────────────────────────────────────────────────────
-- ALTER TABLE ... ADD COLUMN IF NOT EXISTS still takes ACCESS EXCLUSIVE, so a
-- re-run skips it entirely.

do $$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'conversations'
       and column_name = 'inbox_sort_at'
  ) then
    alter table public.conversations add column inbox_sort_at timestamptz;
    comment on column public.conversations.inbox_sort_at is
      'v0.18.205: created_at of the latest message that is not a campaign send (trg_messages_advance_inbox_sort_at and the app''s conversation updates). NULL = no such message yet. Inbox sort key when INBOX_SORT_KEY=inbox_sort_at; last_message_at stays the display time.';
  end if;
end $$;

-- ─── Campaign send predicate ────────────────────────────────────────────────

create or replace function app.is_campaign_send_message(
  p_direction text,
  p_client_message_id text,
  p_author_label text,
  p_send_mode text,
  p_created_at timestamptz
)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select p_direction = 'outbound'
    and (
      starts_with(coalesce(p_client_message_id, ''), 'campaign-recipient:')
      or (
        p_author_label = 'Campaign'
        and p_send_mode = 'template'
        and p_created_at < timestamptz '2026-05-15 00:00:00+00'
      )
    );
$$;

comment on function app.is_campaign_send_message(text, text, text, text, timestamptz) is
  'v0.18.205: true for a message written by campaign dispatch. Mirrors isCampaignSendMessage in packages/domain/src/inbox-campaign-sends.ts.';

-- ─── Trigger: every non-campaign message advances the sort key ──────────────

create or replace function app.advance_conversation_inbox_sort_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(
    (select s.trigger_enabled from public.inbox_sort_settings as s where s.id),
    false
  ) then
    return null;
  end if;

  if app.is_campaign_send_message(
    new.direction::text,
    new.client_message_id,
    new.author_label,
    new.send_mode,
    new.created_at
  ) then
    return null;
  end if;

  -- Matches no row when the key is already at or past this message, e.g.
  -- when the writer set it in its own conversation update: no extra write.
  update public.conversations
     set inbox_sort_at = new.created_at
   where id = new.conversation_id
     and (inbox_sort_at is null or inbox_sort_at < new.created_at);

  return null;
end;
$$;

comment on function app.advance_conversation_inbox_sort_at() is
  'v0.18.205: deferred AFTER INSERT on messages, gated by inbox_sort_settings.trigger_enabled. Advances conversations.inbox_sort_at to the new message''s created_at unless it is a campaign send. Never moves it backwards.';

revoke all on function app.advance_conversation_inbox_sort_at() from public, anon, authenticated;
revoke all on function app.is_campaign_send_message(text, text, text, text, timestamptz) from public, anon, authenticated;

-- A DEFERRABLE INITIALLY DEFERRED constraint trigger, like the realtime
-- capture triggers (20261118200500): the conversation row is updated, and its
-- row lock taken, at COMMIT, so two transactions writing messages to one
-- conversation do not hold each other up for their whole duration. With
-- realtime capture on, an advance is recorded as a conversation.updated
-- change (changed: inbox_sort_at), which tells clients to refresh that row.
-- CREATE OR REPLACE does not apply to constraint triggers, hence the guard.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_trigger as g
     where g.tgrelid = 'public.messages'::regclass
       and g.tgname = 'trg_messages_advance_inbox_sort_at'
  ) then
    execute 'create constraint trigger trg_messages_advance_inbox_sort_at'
      || ' after insert on public.messages'
      || ' deferrable initially deferred'
      || ' for each row execute function app.advance_conversation_inbox_sort_at()';
  end if;
end $$;

-- ─── Label / assignee views ─────────────────────────────────────────────────
-- Same membership, archive and group filters as list_filtered_conversation_ids
-- (20260601000000), paged by tier: p_unsorted = false pages the main tier by
-- (inbox_sort_at, id); p_unsorted = true pages the second tier by
-- (last_message_at, id). sort_at is the tier's keyset value.

create or replace function public.list_filtered_conversation_ids_by_inbox_sort(
  p_workspace_id uuid,
  p_label_ids uuid[] default null,
  p_assignee_ids uuid[] default null,
  p_limit integer default 50,
  p_unsorted boolean default false,
  p_cursor_sort_at timestamptz default null,
  p_cursor_id uuid default null,
  p_include_archived boolean default false,
  p_groups_only boolean default false
)
returns table(conversation_id uuid, sort_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_label_ids uuid[] := coalesce(p_label_ids, '{}'::uuid[]);
  v_assignee_ids uuid[] := coalesce(p_assignee_ids, '{}'::uuid[]);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if not coalesce(p_unsorted, false) then
    return query
    select c.id, c.inbox_sort_at
      from public.conversations as c
     where c.workspace_id = p_workspace_id
       and c.inbox_sort_at is not null
       and (p_include_archived or c.archived_at is null)
       and (
         not p_groups_only
         or c.metadata->>'chatType' = 'group'
         or c.metadata->>'conversationType' = 'group'
         or c.metadata->>'type' = 'group'
         or c.metadata->>'isGroup' = 'true'
       )
       and (
         cardinality(v_label_ids) = 0
         or not exists (
           select 1
             from unnest(v_label_ids) as required(label_id)
            where not exists (
              select 1
                from public.conversation_label_links as links
               where links.workspace_id = p_workspace_id
                 and links.conversation_id = c.id
                 and links.label_id = required.label_id
            )
         )
       )
       and (
         cardinality(v_assignee_ids) = 0
         or c.assignee_user_id = any(v_assignee_ids)
         or exists (
           select 1
             from public.conversation_assignees as assignees
            where assignees.workspace_id = p_workspace_id
              and assignees.conversation_id = c.id
              and assignees.user_id = any(v_assignee_ids)
         )
       )
       and (
         p_cursor_sort_at is null
         or p_cursor_id is null
         or c.inbox_sort_at < p_cursor_sort_at
         or (c.inbox_sort_at = p_cursor_sort_at and c.id < p_cursor_id)
       )
     order by c.inbox_sort_at desc, c.id desc
     limit v_limit;
  else
    return query
    select c.id, c.last_message_at
      from public.conversations as c
     where c.workspace_id = p_workspace_id
       and c.inbox_sort_at is null
       and (p_include_archived or c.archived_at is null)
       and (
         not p_groups_only
         or c.metadata->>'chatType' = 'group'
         or c.metadata->>'conversationType' = 'group'
         or c.metadata->>'type' = 'group'
         or c.metadata->>'isGroup' = 'true'
       )
       and (
         cardinality(v_label_ids) = 0
         or not exists (
           select 1
             from unnest(v_label_ids) as required(label_id)
            where not exists (
              select 1
                from public.conversation_label_links as links
               where links.workspace_id = p_workspace_id
                 and links.conversation_id = c.id
                 and links.label_id = required.label_id
            )
         )
       )
       and (
         cardinality(v_assignee_ids) = 0
         or c.assignee_user_id = any(v_assignee_ids)
         or exists (
           select 1
             from public.conversation_assignees as assignees
            where assignees.workspace_id = p_workspace_id
              and assignees.conversation_id = c.id
              and assignees.user_id = any(v_assignee_ids)
         )
       )
       and (
         p_cursor_sort_at is null
         or p_cursor_id is null
         or c.last_message_at < p_cursor_sort_at
         or (c.last_message_at = p_cursor_sort_at and c.id < p_cursor_id)
       )
     order by c.last_message_at desc, c.id desc
     limit v_limit;
  end if;
end;
$$;

revoke all on function public.list_filtered_conversation_ids_by_inbox_sort(
  uuid, uuid[], uuid[], integer, boolean, timestamptz, uuid, boolean, boolean
) from public, anon, authenticated;
grant execute on function public.list_filtered_conversation_ids_by_inbox_sort(
  uuid, uuid[], uuid[], integer, boolean, timestamptz, uuid, boolean, boolean
) to service_role;

-- ─── Backfill (run after applying; see the rollout notes above) ─────────────
-- Processes up to p_limit conversations with id > p_after_id (null = from the
-- start), in id order, and sets inbox_sort_at to the conversation's latest
-- non-campaign message time (left NULL when there is none). Never moves the
-- key backwards, so it is safe alongside the trigger and safe to re-run.
-- Returns the last conversation id of the batch, or NULL when done.
-- Side effect: trg_conversations_updated_at bumps updated_at on the rows it
-- changes.

create or replace function public.backfill_conversation_inbox_sort_at(
  p_after_id uuid default null,
  p_limit integer default 1000
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last_id uuid;
begin
  with batch as (
    select c.id
      from public.conversations as c
     where p_after_id is null or c.id > p_after_id
     order by c.id
     limit least(greatest(coalesce(p_limit, 1000), 1), 10000)
  ),
  latest as (
    select b.id,
           (
             select m.created_at
               from public.messages as m
              where m.conversation_id = b.id
                and not app.is_campaign_send_message(
                  m.direction::text,
                  m.client_message_id,
                  m.author_label,
                  m.send_mode,
                  m.created_at
                )
              order by m.created_at desc
              limit 1
           ) as sort_at
      from batch as b
  ),
  advanced as (
    update public.conversations as c
       set inbox_sort_at = latest.sort_at
      from latest
     where c.id = latest.id
       and latest.sort_at is not null
       and (c.inbox_sort_at is null or c.inbox_sort_at < latest.sort_at)
    returning c.id
  )
  select batch.id
    into v_last_id
    from batch
   order by batch.id desc
   limit 1;

  return v_last_id;
end;
$$;

comment on function public.backfill_conversation_inbox_sort_at(uuid, integer) is
  'v0.18.205: one backfill batch for conversations.inbox_sort_at. Returns the last id processed, NULL when done. Re-runnable.';

revoke all on function public.backfill_conversation_inbox_sort_at(uuid, integer) from public, anon, authenticated;
grant execute on function public.backfill_conversation_inbox_sort_at(uuid, integer) to service_role;

commit;
