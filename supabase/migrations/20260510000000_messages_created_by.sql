-- ---------------------------------------------------------------------------
-- messages.created_by — operator attribution column
-- ---------------------------------------------------------------------------
-- Adds a nullable UUID column that records which auth.users row sent an
-- outbound message. Historical rows remain NULL (the information is
-- unrecoverable — the sender was not stored). New outbound messages written
-- by the API will carry the authenticated user's UUID so we can display and
-- audit the real operator name.
--
-- No FK constraint to auth.users: cross-schema FKs in Supabase require
-- the referenced table to be in the same schema or use a trigger-based
-- approach. The UUID is still useful for joins via
--   JOIN auth.users u ON u.id = m.created_by
-- which works fine without an enforced constraint.
--
-- Index: we filter / group by created_by when computing per-operator
-- performance stats, so a partial index on outbound rows is worthwhile.
-- ---------------------------------------------------------------------------

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS created_by uuid DEFAULT NULL;

COMMENT ON COLUMN public.messages.created_by IS
  'auth.users.id of the operator who sent this message. NULL for historical rows, campaign messages, and AI-generated messages.';

CREATE INDEX IF NOT EXISTS idx_messages_created_by
  ON public.messages (workspace_id, created_by)
  WHERE created_by IS NOT NULL;
