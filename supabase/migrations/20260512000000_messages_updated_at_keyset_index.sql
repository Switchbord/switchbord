-- BORD-513 prerequisite: index supporting the inbox cache delta API's
-- &updatedAfter=&updatedAfterId= path. The existing keyset on
-- (created_at, id) cannot see status mutations because UPDATE on a
-- delivery_status change does not bump created_at. The cache reconciles
-- those mutations by paging on updated_at, tiebreaking on id.
--
-- Composite ordering (workspace_id, conversation_id, updated_at, id)
-- matches the route's WHERE workspace_id=$1 AND conversation_id=$2
-- ORDER BY updated_at, id LIMIT N pattern. The `IF NOT EXISTS` guard
-- keeps the migration idempotent across environments where the index
-- may have been created out-of-band.

CREATE INDEX IF NOT EXISTS idx_messages_workspace_conversation_updated_at
  ON public.messages (workspace_id, conversation_id, updated_at, id);

COMMENT ON INDEX public.idx_messages_workspace_conversation_updated_at IS
  'BORD-513: supports the inbox cache delta API''s updatedAfter cursor for status mutation reconciliation.';
