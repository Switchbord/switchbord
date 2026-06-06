-- 20260604130000_broadcast_outbox_status_check_idempotent.sql
--
-- Idempotent re-statement of the broadcast_outbox status CHECK constraint
-- originally added in migration 20260524000000 (audit finding M-1).
--
-- The original migration added `broadcast_outbox_status_check` WITHOUT a
-- drop-if-exists guard, so re-applying it errors with "constraint already
-- exists". The Switchbord ledger has historically had holes, so migrations
-- must be safe to re-run. This migration drops ANY check constraint on
-- broadcast_outbox whose DEFINITION references the `status` column
-- (name-agnostic, in case the historical name differs) and re-adds it under
-- the canonical name.
--
-- Behavior is unchanged: status is still constrained to ('pending','sent',
-- 'failed'). This is constraint-only and additive — no data change.
--
-- Note: the phone-format check on the same table
-- (broadcast_outbox_phone_number_e164_format) does NOT reference "status" in
-- its definition, so the name-agnostic loop below will not drop it.

begin;
DO $$
DECLARE v_conname text;
BEGIN
  FOR v_conname IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.broadcast_outbox'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.broadcast_outbox DROP CONSTRAINT %I', v_conname);
  END LOOP;
  ALTER TABLE public.broadcast_outbox
    ADD CONSTRAINT broadcast_outbox_status_check
    CHECK (status IN ('pending','sent','failed'));
END$$;
commit;
