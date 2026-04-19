-- Migration: BORD-291 part A — add rate_limited to outbox_job_status enum
-- Must be its own migration file; ALTER TYPE ADD VALUE cannot be used in the
-- same transaction as objects that reference the new enum value.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum
    WHERE enumlabel = 'rate_limited'
      AND enumtypid = (
        SELECT oid FROM pg_type WHERE typname = 'outbox_job_status'
      )
  ) THEN
    ALTER TYPE outbox_job_status ADD VALUE 'rate_limited';
  END IF;
END;
$$;
