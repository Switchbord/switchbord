-- BORD: keyset (cursor) pagination for the inbox conversation list.
--
-- The inbox list now pages by (last_message_at DESC, id DESC) with a keyset
-- predicate WHERE (last_message_at, id) < (cursor.last_message_at, cursor.id),
-- which is immune to realtime reordering and has no fixed window. The existing
-- idx_conversations_ws_archived_lastmsg index lacks the `id` tie-breaker, so a
-- page boundary that falls between two rows sharing the same last_message_at
-- could skip or duplicate rows. This composite index adds the id tie-breaker so
-- the keyset order and predicate are fully index-backed.
create index if not exists idx_conversations_ws_archived_lastmsg_id
  on public.conversations (workspace_id, archived_at, last_message_at desc, id desc);
