-- v0.18.205: indexes for the two inbox tiers of conversations.inbox_sort_at
-- (20261128010000). MANUAL, like the column migration; apply it right after.
--
-- Non-transactional migration: CREATE INDEX CONCURRENTLY must run outside
-- BEGIN/COMMIT (same as 20260703000000_inbox_search_indexes.sql). The builds
-- take no lock that blocks reads or writes on conversations.
--
-- IF NOT EXISTS would silently keep an INVALID index left by an interrupted
-- concurrent build, so the file refuses to start when one exists (drop it
-- with DROP INDEX CONCURRENTLY and re-run) and fails at the end unless both
-- indexes exist and are valid.

-- 1. No INVALID leftovers.
do $$
declare
  v_index text;
begin
  for v_index in
    select c.relname
      from pg_catalog.pg_index as i
      join pg_catalog.pg_class as c on c.oid = i.indexrelid
      join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname in (
         'idx_conversations_ws_inbox_sort_at_id',
         'idx_conversations_ws_unsorted_lastmsg_id'
       )
       and not i.indisvalid
  loop
    raise exception using
      errcode = '55000',
      message = format(
        'index public.%s is INVALID (an interrupted CREATE INDEX CONCURRENTLY); run: DROP INDEX CONCURRENTLY public.%s; then re-run this migration',
        v_index,
        v_index
      );
  end loop;
end $$;

-- 2. Main tier: WHERE workspace_id = ? AND inbox_sort_at IS NOT NULL
--    ORDER BY inbox_sort_at DESC, id DESC (keyset on (inbox_sort_at, id)).
create index concurrently if not exists idx_conversations_ws_inbox_sort_at_id
  on public.conversations (workspace_id, inbox_sort_at desc, id desc)
  where inbox_sort_at is not null;

-- 3. Second tier: WHERE workspace_id = ? AND inbox_sort_at IS NULL
--    ORDER BY last_message_at DESC, id DESC (keyset on (last_message_at, id)).
create index concurrently if not exists idx_conversations_ws_unsorted_lastmsg_id
  on public.conversations (workspace_id, last_message_at desc, id desc)
  where inbox_sort_at is null;

-- 4. Both exist and are valid.
do $$
declare
  v_valid integer;
begin
  select count(*)
    into v_valid
    from pg_catalog.pg_index as i
    join pg_catalog.pg_class as c on c.oid = i.indexrelid
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in (
       'idx_conversations_ws_inbox_sort_at_id',
       'idx_conversations_ws_unsorted_lastmsg_id'
     )
     and i.indisvalid;
  if v_valid <> 2 then
    raise exception using
      errcode = '55000',
      message = 'inbox_sort_at indexes are missing or INVALID after the concurrent build; drop any INVALID one with DROP INDEX CONCURRENTLY and re-run this migration';
  end if;
end $$;
