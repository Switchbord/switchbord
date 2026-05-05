begin;

-- BORD-617: Release outbox jobs whose worker leases have expired.
--
-- A worker that crashes mid-job (kill -9, OOM, Railway redeploy mid-execution)
-- leaves its row in status='running' forever. The claim function uses
-- SELECT FOR UPDATE SKIP LOCKED so this doesn't block other claims, but the
-- *job* itself is permanently lost — the underlying work (e.g. an outbound
-- WhatsApp message) is never delivered and never retried.
--
-- This function finds running jobs older than `p_max_age` and either:
--   (a) returns them to 'pending' if attempt_count < max_attempts, so the
--       next worker tick picks them up, OR
--   (b) marks them 'failed' with last_error='lease expired' if they've
--       already exhausted their retries.
--
-- Returns the count of rows touched. Safe to call concurrently — uses
-- SELECT FOR UPDATE SKIP LOCKED so two workers calling at once won't
-- double-touch a row.

create or replace function public.release_stuck_outbox_jobs(
  p_max_age interval default interval '10 minutes'
)
returns table (
  released_count integer,
  failed_count integer
)
language plpgsql
security definer
as $$
declare
  v_now timestamptz := timezone('utc', now());
  v_cutoff timestamptz := v_now - p_max_age;
  v_released integer := 0;
  v_failed integer := 0;
begin
  -- Pass 1: rows with retries left → back to 'pending'.
  with stuck as (
    select id, attempt_count, max_attempts
    from outbox_jobs
    where status = 'running'
      and started_at < v_cutoff
      and attempt_count < max_attempts
    for update skip locked
  ),
  released as (
    update outbox_jobs j
    set
      status = 'pending',
      started_at = null,
      retry_after = null
    from stuck
    where j.id = stuck.id
    returning j.id
  )
  select count(*)::integer into v_released from released;

  -- Pass 2: rows with no retries left → 'failed' with diagnostic note.
  with exhausted as (
    select id
    from outbox_jobs
    where status = 'running'
      and started_at < v_cutoff
      and attempt_count >= max_attempts
    for update skip locked
  ),
  failed as (
    update outbox_jobs j
    set
      status = 'failed',
      finished_at = v_now,
      last_error = format(
        'lease expired after %s; releasing as failed (attempts=%s/%s)',
        v_now - j.started_at,
        j.attempt_count,
        j.max_attempts
      )
    from exhausted
    where j.id = exhausted.id
    returning j.id
  )
  select count(*)::integer into v_failed from failed;

  return query select v_released, v_failed;
end;
$$;

grant execute on function public.release_stuck_outbox_jobs(interval) to service_role;

commit;
