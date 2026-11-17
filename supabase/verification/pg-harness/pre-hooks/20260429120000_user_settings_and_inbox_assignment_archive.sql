-- BORD-1087 / BORD-1086 (migration-order defect): this migration backfills archived_at from
-- conversations.closed_at, but closed_at is only added later, by
-- 20260501000000_conversation_actions.sql (ADD COLUMN IF NOT EXISTS). Production has the column, so
-- the two were applied out of order there. Replay adds it first, exactly as 20260501000000 does;
-- that migration's ADD COLUMN IF NOT EXISTS is then a no-op. Harness container only.
alter table public.conversations add column if not exists closed_at timestamptz null;
