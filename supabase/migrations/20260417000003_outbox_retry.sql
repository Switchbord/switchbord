-- Migration: BORD-291 outbox_jobs retry columns for Meta rate-limit backoff
--
-- Adds:
--   retry_after  - timestamp after which a rate_limited job may be re-claimed
--   attempts     - cumulative rate-limit attempt counter (separate from attempt_count)
--
-- The worker sets status='rate_limited', retry_after=now()+Nmin on Meta errors
-- 131056 (per-phone rate limit, +1 min) and 131042 (queue exhaustion, +5 min).
-- The claim_next_outbox_job RPC is updated to also pick up 'rate_limited' rows
-- whose retry_after has elapsed.

ALTER TABLE outbox_jobs
  ADD COLUMN IF NOT EXISTS retry_after timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS attempts integer DEFAULT 0 NOT NULL;

-- Index for worker polling efficiency: only scans rate_limited rows
CREATE INDEX IF NOT EXISTS idx_outbox_jobs_retry_after
  ON outbox_jobs (retry_after)
  WHERE status = 'rate_limited';

-- Extend the outbox_job_status enum to include 'rate_limited'
-- Use DO block to guard against re-running on an already-migrated DB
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

-- Update claim_next_outbox_job to also pick up rate_limited jobs whose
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
