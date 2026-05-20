-- BORD-721: idempotency/dedupe naming compatibility hardening
--
-- Goal:
-- 1) Keep existing hot-path schema and constraint names stable.
-- 2) Introduce additive `idempotency_key` compatibility columns on legacy dedupe tables.
-- 3) Keep columns in sync with lightweight triggers.
--
-- Notes:
-- - We intentionally DO NOT rename existing columns or UNIQUE constraints in this slice.
-- - Runtime duplicate detection in API/worker paths currently depends on existing constraint names.

-- Fail fast if DDL cannot acquire locks quickly on hot write tables.
SET lock_timeout = '2s';
SET statement_timeout = '30s';

-- 1) Add compatibility columns (nullable, additive, low risk)
ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE public.outbox_jobs
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE public.account_alerts
  ADD COLUMN IF NOT EXISTS idempotency_key text;

-- 2) Keep both columns synchronized during transition window.
--
-- IMPORTANT:
-- - We intentionally avoid wide backfills in this transactional migration to keep
--   row-lock duration low on hot write tables.
-- - Existing rows may keep idempotency_key NULL until a controlled background
--   backfill is run (or rows are naturally touched by writes).
-- - New writes are covered immediately via trigger-level mirroring.

-- 3) Keep both columns synchronized during transition window
CREATE OR REPLACE FUNCTION public.sync_legacy_dedupe_and_idempotency_key()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- mirror whichever side was provided first
  IF NEW.idempotency_key IS NULL AND NEW.dedupe_key IS NOT NULL THEN
    NEW.idempotency_key := NEW.dedupe_key;
  ELSIF NEW.dedupe_key IS NULL AND NEW.idempotency_key IS NOT NULL THEN
    NEW.dedupe_key := NEW.idempotency_key;
  END IF;

  -- if both present but differ, fail closed
  IF NEW.idempotency_key IS NOT NULL
     AND NEW.dedupe_key IS NOT NULL
     AND NEW.idempotency_key <> NEW.dedupe_key THEN
    RAISE EXCEPTION 'dedupe_key and idempotency_key must match'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_webhook_events_sync_dedupe_idempotency ON public.webhook_events;
CREATE TRIGGER trg_webhook_events_sync_dedupe_idempotency
BEFORE INSERT OR UPDATE ON public.webhook_events
FOR EACH ROW
EXECUTE FUNCTION public.sync_legacy_dedupe_and_idempotency_key();

DROP TRIGGER IF EXISTS trg_outbox_jobs_sync_dedupe_idempotency ON public.outbox_jobs;
CREATE TRIGGER trg_outbox_jobs_sync_dedupe_idempotency
BEFORE INSERT OR UPDATE ON public.outbox_jobs
FOR EACH ROW
EXECUTE FUNCTION public.sync_legacy_dedupe_and_idempotency_key();

DROP TRIGGER IF EXISTS trg_account_alerts_sync_dedupe_idempotency ON public.account_alerts;
CREATE TRIGGER trg_account_alerts_sync_dedupe_idempotency
BEFORE INSERT OR UPDATE ON public.account_alerts
FOR EACH ROW
EXECUTE FUNCTION public.sync_legacy_dedupe_and_idempotency_key();


