-- BORD-1102 (F2) / BORD-1111 (A6), ADR RT section 4.1 (PR RT-1): realtime change capture
-- for the v2 event contract (C2; packages/realtime/src/v2/contract.ts, REALTIME_CHANGE_TYPES).
--
-- What it does
--   Every committed inbox change (messages, conversations, message_drafts) is captured by
--   AFTER ROW triggers in the writer's own transaction into public.realtime_changes, with a
--   dense per-workspace seq taken from a counter row:
--     insert into public.realtime_workspace_state ... on conflict (workspace_id)
--       do update set last_seq = last_seq + 1 returning last_seq
--   The counter row stays locked until the writer commits, so within a workspace seq order
--   is commit order, and a rolled-back write leaves no gap. Removing a workspace member
--   rotates the workspace channel key and records a channel.rotated change.
--   Publishers (RT-2 relay, RT-3 sweep) read seq > published_seq under a short lease on
--   public.realtime_publish_cursors, a separate row, so they never wait on writers' locks.
--
-- The capture triggers are DEFERRABLE INITIALLY DEFERRED constraint triggers (still AFTER
-- ROW): each row event is queued and the counter row is locked at COMMIT, as the last lock
-- the transaction takes. Allocating at statement time would hold the counter row for the
-- rest of the transaction and could deadlock two writers of one workspace that lock rows in
-- opposite order (message insert, then conversation update, against a conversation update
-- whose trigger then waits on the counter). Deferral keeps the lock to the commit window,
-- and seq order is still commit order (test: realtime-change-capture.pg-test.ts).
--
-- DORMANT. Capture is OFF: realtime_capture_settings.enabled = false. Every capture trigger
-- returns at its first statement (no counter write, no change row), so production data
-- stays byte-identical until the controller runs
--   update public.realtime_capture_settings set enabled = true, updated_at = now();
-- Two writers ignore the switch, and both touch only realtime_workspace_state:
-- realtime_ensure_workspace_state() (the ticket route needs a channel key; it is
-- unreachable while REALTIME_BACKEND=supabase) and the channel key rotation on a member
-- delete / user_id / workspace_id update. Revocation must not depend on the switch; it
-- updates an existing state row only (none exist until a ticket is minted), and the
-- channel.rotated change (with its seq) is recorded only while capture is on.
--
-- realtime_changes.created_at (the C2 `at`, the sweep's min-age and the prune order) is
-- clock_timestamp() at capture, i.e. at COMMIT, not the writer's transaction start. It
-- is taken under the counter-row lock, so created_at order is seq order per workspace.
--
-- CAVEAT for later migrations and hotfix SQL (independent of the switch): the deferred
-- triggers queue an event for each captured row write (messages insert and status /
-- error_code / body / payload update, every conversations and message_drafts write,
-- workspace_members delete or user_id / workspace_id update), and the events stay
-- pending until COMMIT. DDL on one of those tables
-- (ALTER TABLE, CREATE INDEX, ...) after DML on it in the same transaction therefore fails
-- with 55006 "cannot ALTER TABLE ... because it has pending trigger events". Run
--   set constraints all immediate;
-- before the DDL, or split the DML and the DDL into separate files.
--
-- ADDITIVE ONLY: four new tables, new functions, five new triggers. No existing table is
-- altered, scanned or rewritten. CREATE TRIGGER and the new foreign keys take SHARE ROW
-- EXCLUSIVE on messages, conversations, message_drafts, workspace_members and workspaces
-- (writes wait, reads do not) for the few milliseconds of this transaction; lock_timeout
-- makes the migration fail fast instead of queueing behind long transactions. Re-running
-- the file changes nothing (if not exists / create or replace / on conflict do nothing).
--
-- Privileges: RLS on with no policies on all four tables; everything revoked from public,
-- anon and authenticated (Supabase default privileges would grant them DML); service_role
-- gets exactly what the RPCs need. The RPCs are SECURITY INVOKER and service_role only.
-- Trigger functions live in the non-exposed schema app, are SECURITY DEFINER with an empty
-- search_path and fully qualified names, and nobody but the owner may execute them.
-- fields hold ids, enums, counters, timestamps and column names only: never message
-- bodies, payload contents, names, phone numbers or subjects.
--
-- Rollback (not applied): drop the five triggers, the twelve functions and the four tables;
-- the SQL is in the PR body. Turning the switch off is the first-line rollback.

begin;

-- Fail fast instead of queueing behind long transactions on the hot tables.
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Preconditions: pgcrypto in schema extensions (Supabase default; the channel key needs a
-- CSPRNG) and the columns the late-bound trigger bodies read.
do $$
declare
  v_missing text;
begin
  if to_regprocedure('extensions.gen_random_bytes(integer)') is null then
    raise exception using
      errcode = '42883',
      message = 'extensions.gen_random_bytes(integer) is missing: install pgcrypto in schema extensions first';
  end if;
  if to_regnamespace('app') is null then
    raise exception using errcode = '3F000', message = 'schema app is missing';
  end if;

  select string_agg(format('%s.%s', r.tbl, r.col), ', ')
    into v_missing
    from (values
      ('messages', 'workspace_id'), ('messages', 'conversation_id'), ('messages', 'direction'),
      ('messages', 'status'), ('messages', 'error_code'), ('messages', 'body'),
      ('messages', 'payload'), ('messages', 'created_at'),
      ('conversations', 'workspace_id'), ('conversations', 'status'),
      ('conversations', 'assignee_user_id'), ('conversations', 'unread_count'),
      ('conversations', 'last_message_at'), ('conversations', 'needs_human'),
      ('conversations', 'updated_at'),
      ('message_drafts', 'workspace_id'), ('message_drafts', 'conversation_id'),
      ('message_drafts', 'status'),
      ('workspace_members', 'workspace_id'), ('workspace_members', 'user_id')
    ) as r (tbl, col)
   where not exists (
     select 1
       from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = r.tbl and c.column_name = r.col
   );
  if v_missing is not null then
    raise exception using
      errcode = '42703',
      message = format('realtime change capture: missing columns %s', v_missing);
  end if;
end $$;

-- ─── Tables ──────────────────────────────────────────────────────────────────

create table if not exists public.realtime_capture_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.realtime_capture_settings (id, enabled)
values (true, false)
on conflict (id) do nothing;

comment on table public.realtime_capture_settings is
  'BORD-1102: single-row switch for realtime change capture (ADR RT 4.1). enabled = false (default): every capture trigger returns at its first statement.';

-- Updated on every captured change (HOT updates): leave room on the page.
create table if not exists public.realtime_workspace_state (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  last_seq bigint not null default 0 check (last_seq >= 0),
  channel_key text not null default encode(extensions.gen_random_bytes(8), 'hex')
    check (channel_key ~ '^[0-9a-f]{16}$'),
  previous_channel_key text check (previous_channel_key ~ '^[0-9a-f]{16}$'),
  updated_at timestamptz not null default now()
) with (fillfactor = 50);

comment on table public.realtime_workspace_state is
  'BORD-1102: per-workspace realtime counter (last_seq, dense, allocated by the capture triggers at commit) and AppSync channel key (/ws/{workspaceId}/{channelKey}); rotated when a member is removed.';

create table if not exists public.realtime_changes (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  seq bigint not null check (seq > 0),
  type text not null check (type in (
    'message.created', 'message.status', 'message.updated',
    'conversation.created', 'conversation.updated', 'conversation.deleted',
    'draft.changed', 'channel.rotated'
  )),
  conversation_id uuid,
  entity_id uuid,
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  created_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, seq)
);

-- Pruning scans oldest first.
create index if not exists idx_realtime_changes_created_at
  on public.realtime_changes (created_at);

comment on table public.realtime_changes is
  'BORD-1102: captured inbox changes, one row per committed change, dense seq per workspace (C2). entity_id = message, draft or conversation id. fields: ids, enums, counters, timestamps only, never bodies, names, phones or subjects. Retention: realtime_prune_changes (7 days).';

create table if not exists public.realtime_publish_cursors (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  published_seq bigint not null default 0 check (published_seq >= 0),
  lease_owner text,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
) with (fillfactor = 50);

comment on table public.realtime_publish_cursors is
  'BORD-1102: relay cursor per workspace (published_seq) and its publish lease; separate from realtime_workspace_state so publishers never wait on writers.';

alter table public.realtime_capture_settings enable row level security;
alter table public.realtime_workspace_state enable row level security;
alter table public.realtime_changes enable row level security;
alter table public.realtime_publish_cursors enable row level security;

revoke all on table
  public.realtime_capture_settings,
  public.realtime_workspace_state,
  public.realtime_changes,
  public.realtime_publish_cursors
from public, anon, authenticated, service_role;

grant select on table public.realtime_capture_settings to service_role;
grant select, insert on table public.realtime_workspace_state to service_role;
grant select, delete on table public.realtime_changes to service_role;
grant select, insert, update on table public.realtime_publish_cursors to service_role;

-- ─── Capture (schema app, not exposed through PostgREST) ────────────────────

-- Allocates the next seq of the workspace and records one change. Called only by the
-- trigger functions below (as their owner); EXECUTE is revoked from everyone else.
create or replace function app.realtime_record_change(
  p_workspace_id uuid,
  p_type text,
  p_conversation_id uuid,
  p_entity_id uuid,
  p_fields jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_seq bigint;
begin
  -- A row removed or nulled by ON DELETE CASCADE / SET NULL while its workspace is being
  -- deleted: the workspace row is gone (the counter row could not reference it) and the
  -- workspace's realtime rows cascade away anyway.
  if not exists (select 1 from public.workspaces as w where w.id = p_workspace_id) then
    return;
  end if;

  insert into public.realtime_workspace_state as s (workspace_id, last_seq)
  values (p_workspace_id, 1)
  on conflict (workspace_id) do update
    set last_seq = s.last_seq + 1,
        updated_at = now()
  returning s.last_seq into v_seq;

  -- clock_timestamp(), not now(): the capture (commit) time, taken under the counter-row
  -- lock, so created_at order is seq order within the workspace.
  insert into public.realtime_changes (workspace_id, seq, type, conversation_id, entity_id, fields, created_at)
  values (p_workspace_id, v_seq, p_type, p_conversation_id, p_entity_id, coalesce(p_fields, '{}'::jsonb),
          clock_timestamp());
end;
$$;

comment on function app.realtime_record_change(uuid, text, uuid, uuid, jsonb) is
  'BORD-1102: seq allocation (counter row upsert, locked until commit) + one realtime_changes row (created_at = clock_timestamp() at capture). Internal to the capture triggers.';

create or replace function app.realtime_capture_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce((select s.enabled from public.realtime_capture_settings as s where s.id), false) then
    return null;
  end if;

  if tg_op = 'INSERT' then
    perform app.realtime_record_change(
      new.workspace_id, 'message.created', new.conversation_id, new.id,
      jsonb_build_object(
        'direction', new.direction,
        'status', new.status,
        'createdAt', to_char(new.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
    );
    return null;
  end if;

  -- UPDATE: the trigger's WHEN clause already requires a distinct status, error_code, body
  -- or payload. Status/error-code-only changes are message.status. errorCode is copied
  -- only when it looks like a code: some writers store free-text reasons in error_code.
  perform app.realtime_record_change(
    new.workspace_id,
    case
      when new.body is not distinct from old.body and new.payload is not distinct from old.payload
        then 'message.status'
      else 'message.updated'
    end,
    new.conversation_id, new.id,
    jsonb_build_object(
      'status', new.status,
      'errorCode', case when new.error_code ~ '^[A-Za-z0-9_.:-]{1,64}$' then new.error_code end
    )
  );
  return null;
end;
$$;

create or replace function app.realtime_capture_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_changed jsonb;
begin
  if not coalesce((select s.enabled from public.realtime_capture_settings as s where s.id), false) then
    return null;
  end if;

  if tg_op = 'INSERT' then
    perform app.realtime_record_change(
      new.workspace_id, 'conversation.created', new.id, new.id,
      jsonb_build_object('status', new.status)
    );
    return null;
  elsif tg_op = 'DELETE' then
    perform app.realtime_record_change(
      old.workspace_id, 'conversation.deleted', old.id, old.id,
      jsonb_build_object('status', old.status)
    );
    return null;
  end if;

  -- UPDATE: ignore updated_at-only and no-op updates.
  v_old := to_jsonb(old) - 'updated_at';
  v_new := to_jsonb(new) - 'updated_at';
  if v_new = v_old then
    return null;
  end if;

  -- Column names only, never their values.
  select coalesce(jsonb_agg(n.key order by n.key), '[]'::jsonb)
    into v_changed
    from jsonb_each(v_new) as n
   where (v_old -> n.key) is distinct from n.value;

  perform app.realtime_record_change(
    new.workspace_id, 'conversation.updated', new.id, new.id,
    jsonb_build_object(
      'status', new.status,
      'assigneeUserId', new.assignee_user_id,
      'unreadCount', new.unread_count,
      'lastMessageAt', to_char(new.last_message_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'needsHuman', new.needs_human,
      'changed', v_changed
    )
  );
  return null;
end;
$$;

create or replace function app.realtime_capture_draft()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce((select s.enabled from public.realtime_capture_settings as s where s.id), false) then
    return null;
  end if;

  if tg_op = 'DELETE' then
    perform app.realtime_record_change(
      old.workspace_id, 'draft.changed', old.conversation_id, old.id,
      jsonb_build_object('status', old.status)
    );
    return null;
  end if;

  if tg_op = 'UPDATE' and to_jsonb(new) = to_jsonb(old) then
    return null;
  end if;

  perform app.realtime_record_change(
    new.workspace_id, 'draft.changed', new.conversation_id, new.id,
    jsonb_build_object('status', new.status)
  );
  return null;
end;
$$;

-- ADR RT 4.5: removing a member rotates the channel key in the same transaction, so the
-- relay publishes later changes only to the new channel. Only workspaces that use realtime
-- have a state row; the key update and the channel.rotated seq share one counter-row write.
-- The rotation does not depend on the capture switch (a member removed while capture is
-- off must not keep the channel); only the channel.rotated change and its seq do.
create or replace function app.realtime_rotate_channel_key()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_capture boolean;
  v_seq bigint;
begin
  if tg_op = 'UPDATE'
     and new.user_id is not distinct from old.user_id
     and new.workspace_id is not distinct from old.workspace_id then
    return null;
  end if;

  -- Workspace being deleted: its state row cascades away.
  if not exists (select 1 from public.workspaces as w where w.id = old.workspace_id) then
    return null;
  end if;

  v_capture := coalesce((select s.enabled from public.realtime_capture_settings as s where s.id), false);

  -- No state row (production until a ticket is minted): 0 rows, nothing changes.
  update public.realtime_workspace_state as s
     set previous_channel_key = s.channel_key,
         channel_key = encode(extensions.gen_random_bytes(8), 'hex'),
         last_seq = s.last_seq + case when v_capture then 1 else 0 end,
         updated_at = now()
   where s.workspace_id = old.workspace_id
  returning s.last_seq into v_seq;

  if v_seq is null or not v_capture then
    return null;
  end if;

  insert into public.realtime_changes (workspace_id, seq, type, conversation_id, entity_id, fields, created_at)
  values (old.workspace_id, v_seq, 'channel.rotated', null, null, '{}'::jsonb, clock_timestamp());
  return null;
end;
$$;

comment on function app.realtime_capture_message() is
  'BORD-1102: message.created on insert; message.status (only status/error_code changed) or message.updated (body/payload changed) on update. Gated by realtime_capture_settings.';
comment on function app.realtime_capture_conversation() is
  'BORD-1102: conversation.created / conversation.updated (any column but updated_at) / conversation.deleted. Gated by realtime_capture_settings.';
comment on function app.realtime_capture_draft() is
  'BORD-1102: draft.changed on message_drafts insert / update / delete. Gated by realtime_capture_settings.';
comment on function app.realtime_rotate_channel_key() is
  'BORD-1102: workspace member removed (or moved): new channel_key, previous_channel_key kept (whatever the capture switch says, existing state rows only); one channel.rotated change only while realtime_capture_settings.enabled.';

revoke all on function app.realtime_record_change(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function app.realtime_capture_message() from public, anon, authenticated, service_role;
revoke all on function app.realtime_capture_conversation() from public, anon, authenticated, service_role;
revoke all on function app.realtime_capture_draft() from public, anon, authenticated, service_role;
revoke all on function app.realtime_rotate_channel_key() from public, anon, authenticated, service_role;

-- Constraint triggers have no CREATE OR REPLACE, and DROP TRIGGER would take ACCESS
-- EXCLUSIVE on the hot tables: create each one only when missing, then assert the shape.
do $$
declare
  t record;
begin
  for t in
    select *
      from (values
        ('trg_realtime_capture_messages_insert', 'messages',
         'after insert', null, 'app.realtime_capture_message()'),
        ('trg_realtime_capture_messages_update', 'messages',
         'after update',
         'old.status is distinct from new.status or old.error_code is distinct from new.error_code'
           || ' or old.body is distinct from new.body or old.payload is distinct from new.payload',
         'app.realtime_capture_message()'),
        ('trg_realtime_capture_conversations', 'conversations',
         'after insert or update or delete', null, 'app.realtime_capture_conversation()'),
        ('trg_realtime_capture_message_drafts', 'message_drafts',
         'after insert or update or delete', null, 'app.realtime_capture_draft()'),
        ('trg_realtime_rotate_channel_key', 'workspace_members',
         'after delete or update of user_id, workspace_id', null, 'app.realtime_rotate_channel_key()')
      ) as d (name, tbl, events, cond, fn)
  loop
    if not exists (
      select 1 from pg_catalog.pg_trigger as g
       where g.tgrelid = format('public.%I', t.tbl)::regclass and g.tgname = t.name
    ) then
      execute format(
        'create constraint trigger %I %s on public.%I deferrable initially deferred for each row %s execute function %s',
        t.name, t.events, t.tbl,
        case when t.cond is null then '' else format('when (%s)', t.cond) end,
        t.fn
      );
    end if;

    if not exists (
      select 1 from pg_catalog.pg_trigger as g
       where g.tgrelid = format('public.%I', t.tbl)::regclass
         and g.tgname = t.name
         and g.tgconstraint <> 0
         and g.tgdeferrable
         and g.tginitdeferred
         and g.tgenabled = 'O'
         and g.tgfoid = to_regprocedure(t.fn)
    ) then
      raise exception using
        errcode = '42710',
        message = format('trigger %s on public.%s exists with an unexpected definition', t.name, t.tbl);
    end if;
  end loop;
end $$;

-- ─── Relay RPCs (public, SECURITY INVOKER, service_role only) ───────────────
-- Changes are rendered in the C2 shape:
--   {"v":2,"seq":n,"type":t,"ids":{conversationId?,messageId?,draftId?},"fields":{...},"at":"<UTC ISO ms>Z"}

create or replace function public.realtime_claim_publish_batch(
  p_workspace_id uuid,
  p_owner text,
  p_lease_seconds integer default 15,
  p_limit integer default 500
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_lease_seconds integer := least(greatest(coalesce(p_lease_seconds, 15), 1), 60);
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 500);
  v_published_seq bigint;
  v_acquired boolean;
  v_result jsonb;
begin
  if p_workspace_id is null or coalesce(btrim(p_owner), '') = '' then
    raise exception using
      errcode = '22023',
      message = 'realtime_claim_publish_batch: p_workspace_id and p_owner are required';
  end if;

  insert into public.realtime_publish_cursors (workspace_id)
  values (p_workspace_id)
  on conflict (workspace_id) do nothing;

  -- Acquired iff the lease is free, expired, or already ours.
  update public.realtime_publish_cursors as c
     set lease_owner = p_owner,
         lease_until = now() + make_interval(secs => v_lease_seconds),
         updated_at = now()
   where c.workspace_id = p_workspace_id
     and (c.lease_owner is null or c.lease_until is null or c.lease_until <= now() or c.lease_owner = p_owner)
  returning c.published_seq into v_published_seq;
  v_acquired := found;

  if not v_acquired then
    select c.published_seq into v_published_seq
      from public.realtime_publish_cursors as c
     where c.workspace_id = p_workspace_id;
  end if;

  -- One statement, one snapshot: last_seq and the channel keys are never older than the
  -- rows returned (a channel.rotated row always comes with its new key).
  select jsonb_build_object(
           'acquired', v_acquired,
           'published_seq', v_published_seq,
           'last_seq', coalesce(s.last_seq, 0),
           'channel_key', s.channel_key,
           'previous_channel_key', s.previous_channel_key,
           'changes', case when v_acquired then coalesce((
             select jsonb_agg(
                      jsonb_build_object(
                        'v', 2,
                        'seq', b.seq,
                        'type', b.type,
                        'ids', jsonb_strip_nulls(jsonb_build_object(
                          'conversationId', b.conversation_id,
                          'messageId', case when b.type in ('message.created', 'message.status', 'message.updated') then b.entity_id end,
                          'draftId', case when b.type = 'draft.changed' then b.entity_id end
                        )),
                        'fields', b.fields,
                        'at', to_char(b.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                      )
                      order by b.seq
                    )
               from (
                 select rc.seq, rc.type, rc.conversation_id, rc.entity_id, rc.fields, rc.created_at
                   from public.realtime_changes as rc
                  where rc.workspace_id = p_workspace_id
                    and rc.seq > v_published_seq
                  order by rc.seq
                  limit v_limit
               ) as b
           ), '[]'::jsonb) else '[]'::jsonb end
         )
    into v_result
    from (select p_workspace_id as workspace_id) as w
    left join public.realtime_workspace_state as s on s.workspace_id = w.workspace_id;

  return v_result;
end;
$$;

create or replace function public.realtime_complete_publish(
  p_workspace_id uuid,
  p_owner text,
  p_published_seq bigint
)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_published_seq bigint;
begin
  if p_published_seq is null then
    raise exception using errcode = '22023', message = 'realtime_complete_publish: p_published_seq is required';
  end if;

  update public.realtime_publish_cursors as c
     set published_seq = greatest(
           c.published_seq,
           least(
             p_published_seq,
             coalesce((select s.last_seq from public.realtime_workspace_state as s where s.workspace_id = c.workspace_id), 0)
           )
         ),
         lease_owner = null,
         lease_until = null,
         updated_at = now()
   where c.workspace_id = p_workspace_id
     and c.lease_owner = p_owner
  returning c.published_seq into v_published_seq;

  if not found then
    return -1;
  end if;
  return v_published_seq;
end;
$$;

create or replace function public.realtime_release_publish(
  p_workspace_id uuid,
  p_owner text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.realtime_publish_cursors as c
     set lease_owner = null,
         lease_until = null,
         updated_at = now()
   where c.workspace_id = p_workspace_id
     and c.lease_owner = p_owner;
  return found;
end;
$$;

create or replace function public.realtime_pending_workspaces(
  p_min_age_seconds integer default 2,
  p_limit integer default 100
)
returns table (workspace_id uuid, published_seq bigint, last_seq bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.workspace_id, coalesce(c.published_seq, 0), s.last_seq
    from public.realtime_workspace_state as s
    left join public.realtime_publish_cursors as c on c.workspace_id = s.workspace_id
    cross join lateral (
      select rc.created_at
        from public.realtime_changes as rc
       where rc.workspace_id = s.workspace_id
         and rc.seq > coalesce(c.published_seq, 0)
       order by rc.seq
       limit 1
    ) as oldest
   where s.last_seq > coalesce(c.published_seq, 0)
     and (c.lease_owner is null or c.lease_until is null or c.lease_until <= now())
     and oldest.created_at <= now() - make_interval(secs => greatest(coalesce(p_min_age_seconds, 2), 0))
   order by oldest.created_at, s.workspace_id
   limit least(greatest(coalesce(p_limit, 100), 1), 1000);
$$;

create or replace function public.realtime_changes_since(
  p_workspace_id uuid,
  p_after bigint,
  p_limit integer default 200
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 500);
begin
  -- One statement, one snapshot for the page, head_seq and min_retained_seq.
  return (
    with page as (
      select rc.seq, rc.type, rc.conversation_id, rc.entity_id, rc.fields, rc.created_at
        from public.realtime_changes as rc
       where rc.workspace_id = p_workspace_id
         and rc.seq > coalesce(p_after, 0)
       order by rc.seq
       limit v_limit + 1
    )
    select jsonb_build_object(
      'changes', coalesce((
        select jsonb_agg(
                 jsonb_build_object(
                   'v', 2,
                   'seq', b.seq,
                   'type', b.type,
                   'ids', jsonb_strip_nulls(jsonb_build_object(
                     'conversationId', b.conversation_id,
                     'messageId', case when b.type in ('message.created', 'message.status', 'message.updated') then b.entity_id end,
                     'draftId', case when b.type = 'draft.changed' then b.entity_id end
                   )),
                   'fields', b.fields,
                   'at', to_char(b.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                 )
                 order by b.seq
               )
          from (select * from page order by page.seq limit v_limit) as b
      ), '[]'::jsonb),
      'head_seq', coalesce((
        select s.last_seq from public.realtime_workspace_state as s where s.workspace_id = p_workspace_id
      ), 0),
      'min_retained_seq', (
        select min(rc.seq) from public.realtime_changes as rc where rc.workspace_id = p_workspace_id
      ),
      'has_more', (select count(*) from page) > v_limit
    )
  );
end;
$$;

create or replace function public.realtime_ensure_workspace_state(p_workspace_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if p_workspace_id is null then
    raise exception using errcode = '22023', message = 'realtime_ensure_workspace_state: p_workspace_id is required';
  end if;

  select jsonb_build_object('channel_key', s.channel_key, 'last_seq', s.last_seq)
    into v_result
    from public.realtime_workspace_state as s
   where s.workspace_id = p_workspace_id;

  if v_result is null then
    insert into public.realtime_workspace_state (workspace_id)
    values (p_workspace_id)
    on conflict (workspace_id) do nothing;

    select jsonb_build_object('channel_key', s.channel_key, 'last_seq', s.last_seq)
      into v_result
      from public.realtime_workspace_state as s
     where s.workspace_id = p_workspace_id;
  end if;

  return v_result;
end;
$$;

create or replace function public.realtime_prune_changes(
  p_older_than interval default '7 days',
  p_limit integer default 10000
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_older_than interval := coalesce(p_older_than, interval '7 days');
  v_limit integer := least(greatest(coalesce(p_limit, 10000), 1), 50000);
  v_deleted integer;
begin
  if v_older_than < interval '0' then
    raise exception using errcode = '22023', message = 'realtime_prune_changes: p_older_than must not be negative';
  end if;

  with doomed as (
    select rc.workspace_id, rc.seq
      from public.realtime_changes as rc
     where rc.created_at < now() - v_older_than
     order by rc.created_at
     limit v_limit
  ),
  removed as (delete from public.realtime_changes as rc
     using doomed
     where rc.workspace_id = doomed.workspace_id
       and rc.seq = doomed.seq
    returning 1
  )
  select count(*)::integer into v_deleted from removed;

  return v_deleted;
end;
$$;

comment on function public.realtime_claim_publish_batch(uuid, text, integer, integer) is
  'BORD-1102: take or extend the publish lease (free, expired or own; lease 1..60 s) and return {acquired, published_seq, last_seq, channel_key, previous_channel_key, changes[] (seq > published_seq, <= p_limit 1..500, [] when not acquired)}.';
comment on function public.realtime_complete_publish(uuid, text, bigint) is
  'BORD-1102: lease owner only: published_seq = greatest(published_seq, least(p_published_seq, last_seq)), lease cleared; returns it, or -1 (nothing changed) for any other caller.';
comment on function public.realtime_release_publish(uuid, text) is
  'BORD-1102: clear the publish lease if p_owner holds it.';
comment on function public.realtime_pending_workspaces(integer, integer) is
  'BORD-1102 sweep: workspaces with unpublished changes whose oldest unpublished change is at least p_min_age_seconds old and no live lease (limit 1..1000).';
comment on function public.realtime_changes_since(uuid, bigint, integer) is
  'BORD-1102 catch-up: {changes (seq > p_after, limit 1..500), head_seq (0 without state), min_retained_seq (null when none), has_more}.';
comment on function public.realtime_ensure_workspace_state(uuid) is
  'BORD-1102: create the workspace state row (random channel key) if missing; returns {channel_key, last_seq}. Not gated by the capture switch.';
comment on function public.realtime_prune_changes(interval, integer) is
  'BORD-1102: delete changes older than p_older_than, oldest first, at most p_limit (1..50000) rows; returns the count.';

revoke all on function public.realtime_claim_publish_batch(uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.realtime_complete_publish(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.realtime_release_publish(uuid, text) from public, anon, authenticated;
revoke all on function public.realtime_pending_workspaces(integer, integer) from public, anon, authenticated;
revoke all on function public.realtime_changes_since(uuid, bigint, integer) from public, anon, authenticated;
revoke all on function public.realtime_ensure_workspace_state(uuid) from public, anon, authenticated;
revoke all on function public.realtime_prune_changes(interval, integer) from public, anon, authenticated;

grant execute on function public.realtime_claim_publish_batch(uuid, text, integer, integer) to service_role;
grant execute on function public.realtime_complete_publish(uuid, text, bigint) to service_role;
grant execute on function public.realtime_release_publish(uuid, text) to service_role;
grant execute on function public.realtime_pending_workspaces(integer, integer) to service_role;
grant execute on function public.realtime_changes_since(uuid, bigint, integer) to service_role;
grant execute on function public.realtime_ensure_workspace_state(uuid) to service_role;
grant execute on function public.realtime_prune_changes(interval, integer) to service_role;

-- Postconditions: no client role (or PUBLIC) holds any privilege on the new objects, and
-- RLS is on with no policy.
do $$
declare
  v_leaks text;
begin
  select string_agg(format('%s %s to %s', c.oid::regclass, a.privilege_type, coalesce(r.rolname, 'PUBLIC')), ', ')
    into v_leaks
    from pg_catalog.pg_class as c
    cross join lateral pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) as a
    left join pg_catalog.pg_roles as r on r.oid = a.grantee
   where c.oid in (
           'public.realtime_capture_settings'::regclass, 'public.realtime_workspace_state'::regclass,
           'public.realtime_changes'::regclass, 'public.realtime_publish_cursors'::regclass
         )
     and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'));
  if v_leaks is not null then
    raise exception 'BORD-1102: client roles hold table privileges: %', v_leaks;
  end if;

  select string_agg(format('%s to %s', p.oid::regprocedure, coalesce(r.rolname, 'PUBLIC')), ', ')
    into v_leaks
    from pg_catalog.pg_proc as p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) as a
    left join pg_catalog.pg_roles as r on r.oid = a.grantee
   where p.oid in (
           'app.realtime_record_change(uuid, text, uuid, uuid, jsonb)'::regprocedure,
           'app.realtime_capture_message()'::regprocedure,
           'app.realtime_capture_conversation()'::regprocedure,
           'app.realtime_capture_draft()'::regprocedure,
           'app.realtime_rotate_channel_key()'::regprocedure,
           'public.realtime_claim_publish_batch(uuid, text, integer, integer)'::regprocedure,
           'public.realtime_complete_publish(uuid, text, bigint)'::regprocedure,
           'public.realtime_release_publish(uuid, text)'::regprocedure,
           'public.realtime_pending_workspaces(integer, integer)'::regprocedure,
           'public.realtime_changes_since(uuid, bigint, integer)'::regprocedure,
           'public.realtime_ensure_workspace_state(uuid)'::regprocedure,
           'public.realtime_prune_changes(interval, integer)'::regprocedure
         )
     and a.privilege_type = 'EXECUTE'
     and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'));
  if v_leaks is not null then
    raise exception 'BORD-1102: client roles can execute: %', v_leaks;
  end if;

  if exists (
    select 1
      from pg_catalog.pg_class as c
     where c.oid in (
             'public.realtime_capture_settings'::regclass, 'public.realtime_workspace_state'::regclass,
             'public.realtime_changes'::regclass, 'public.realtime_publish_cursors'::regclass
           )
       and (not c.relrowsecurity or exists (select 1 from pg_catalog.pg_policy as p where p.polrelid = c.oid))
  ) then
    raise exception 'BORD-1102: realtime tables must have RLS enabled and no policies';
  end if;
end $$;

commit;
