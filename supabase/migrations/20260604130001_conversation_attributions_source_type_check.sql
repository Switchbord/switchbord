-- 20260604130001_conversation_attributions_source_type_check.sql
--
-- Adds the real source_type CHECK constraint on conversation_attributions
-- that the misnamed `conversation_attributions_provider_source_check` never
-- enforced (audit finding L-1).
--
-- The existing `_provider_source_check` only enforces `provider <> ''` — it
-- does NOT constrain source_type at all despite its name. This migration adds
-- a NEW, correctly-named constraint that limits source_type to the known set
-- of values present in prod: 'ad', 'post', 'referral_conversion'.
--
-- We deliberately do NOT drop or rename the existing provider check: it is
-- harmless, and renaming an already-applied constraint is risky. This is
-- constraint-only, additive, idempotent (safe to re-run) — no data change.
--
-- WIDENING NOTE: if a future source_type value is introduced, this CHECK must
-- be widened FIRST (via a name-agnostic DROP + re-add of the source_type check)
-- BEFORE any row with the new value is inserted, otherwise the insert will fail.

begin;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.conversation_attributions'::regclass
      AND conname = 'conversation_attributions_source_type_check'
  ) THEN
    ALTER TABLE public.conversation_attributions
      ADD CONSTRAINT conversation_attributions_source_type_check
      CHECK (source_type IN ('ad','post','referral_conversion'));
  END IF;
END$$;
commit;
