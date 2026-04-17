-- Migration: BORD-291 outbox_jobs retry columns for Meta rate-limit backoff
--
-- Adds:
--   retry_after  - timestamp after which a rate_limited job may be re-claimed
--   attempts     - cumulative rate-limit attempt counter
--
-- Enum value 'rate_limited' was added in 20260417000002b_outbox_status_enum.sql

-- 1. Add new columns
ALTER TABLE outbox_jobs
  ADD COLUMN IF NOT EXISTS retry_after timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS attempts integer DEFAULT 0 NOT NULL;

-- 2. Index for worker polling efficiency
CREATE INDEX IF NOT EXISTS idx_outbox_jobs_retry_after
  ON outbox_jobs (retry_after)
  WHERE retry_after IS NOT NULL;

-- 3. Update claim_next_outbox_job to also pick up rate_limited jobs whose
-- retry_after window has passed.
CREATE OR REPLACE FUNCTION public.claim_next_outbox_job(
  p_workspace_id uuid DEFAULT NULL
)
RETURNS SETOF outbox_jobs
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
BEGIN
  RETURN QUERY
    WITH candidate AS (
      SELECT id
      FROM outbox_jobs
      WHERE (
          (status = 'pending')
          OR (status = 'rate_limited' AND (retry_after IS NULL OR retry_after <= v_now))
        )
        AND scheduled_at <= v_now
        AND (p_workspace_id IS NULL OR workspace_id = p_workspace_id)
      ORDER BY priority ASC, scheduled_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE outbox_jobs j
    SET
      status        = 'running',
      started_at    = v_now,
      attempt_count = j.attempt_count + 1
    FROM candidate
    WHERE j.id = candidate.id
    RETURNING j.*;
END;
$$;

-- Re-grant execute (idempotent)
GRANT EXECUTE ON FUNCTION public.claim_next_outbox_job(uuid) TO service_role;
