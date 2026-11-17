-- BORD-1089 (v1.2 W1 worker hygiene), part B: fenced outbox leases with
-- heartbeat, a retry deadline, and dead-letter transitions.
--
-- Findings: WRK-05 (no lease token / expiry / heartbeat; complete and fail
-- only check status = 'running'), WRK-07 (attempt_count is bumped by
-- rate-limited re-claims; rate_limited never dead-letters), WRK-21.
--
-- ADDITIVE ONLY, so the currently deployed code keeps working before and after
-- this migration:
--   * three new NULLABLE columns without defaults (catalog-only change, no
--     table rewrite, no backfill);
--   * NEW function names only. claim_next_outbox_job,
--     claim_next_realtime_outbox_job, release_stuck_outbox_jobs and the
--     PostgREST updates in packages/database/src/adapters/outbox.ts keep their
--     definitions and their service_role grant (only anon/authenticated
--     EXECUTE is revoked, see the end) and simply ignore the new columns.
-- No new index: the leased pickers keep the predicates (and therefore the
-- indexes) of the existing pickers, and the lease sweep only scans
-- status = 'running' rows through idx_outbox_jobs_status_schedule.
--
-- Requires 20261116120000_outbox_dead_letter_status.sql (enum value); the
-- precondition below aborts with a clear error otherwise.
-- Also revokes anon/authenticated EXECUTE on the legacy queue functions
-- (claim_next_outbox_job, claim_next_realtime_outbox_job,
-- release_stuck_outbox_jobs); see the block at the end.
-- Rollout: apply this migration before deploying a worker built from
-- BORD-1089 or later. Rollback: redeploy the previous worker; the columns
-- and functions are inert for it.

begin;

-- Fail fast instead of queueing behind long transactions on the hot table.
set local lock_timeout = '5s';

-- Precondition: the enum value from 20261116120000 must exist, otherwise the
-- lease sweep and the dead-letter path would fail at runtime.
do $$
begin
  if not exists (
    select 1
    from pg_enum
    where enumtypid = 'public.outbox_job_status'::regtype
      and enumlabel = 'dead_letter'
  ) then
    raise exception using
      errcode = '55000',
      message = 'outbox_job_status has no dead_letter value: apply 20261116120000_outbox_dead_letter_status.sql first';
  end if;
end $$;

alter table public.outbox_jobs
  add column if not exists lease_token uuid,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists retry_deadline_at timestamptz;

-- Postcondition: `add column if not exists` silently keeps a drifted column,
-- so check the types the functions below rely on.
do $$
declare
  v_mismatch text;
begin
  select string_agg(format('%s is %s', column_name, data_type), ', ')
  into v_mismatch
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'outbox_jobs'
    and (
      (column_name = 'lease_token' and data_type <> 'uuid')
      or (column_name in ('lease_expires_at', 'retry_deadline_at')
          and data_type <> 'timestamp with time zone')
    );
  if v_mismatch is not null then
    raise exception using
      errcode = '42804',
      message = format('outbox_jobs lease columns have unexpected types: %s', v_mismatch);
  end if;
end $$;

comment on column public.outbox_jobs.lease_token is
  'BORD-1089: fencing token of the current lease, set by the *_leased claim functions. complete/fail/heartbeat succeed only with the matching token.';
comment on column public.outbox_jobs.lease_expires_at is
  'BORD-1089: lease expiry; extended by heartbeat_outbox_job_lease, released by release_expired_outbox_leases.';
comment on column public.outbox_jobs.retry_deadline_at is
  'BORD-1089: set on the first retryable failure or rate limit; once a retry would land after it the job is dead-lettered.';

-- ─── Claim: general picker + fencing token ───────────────────────────────────
-- Same candidate predicate and ordering as claim_next_outbox_job
-- (20260708170000_claim_outbox_job_slow_lane.sql); additionally sets a fresh
-- lease token and expiry in the same UPDATE.
create or replace function public.claim_next_outbox_job_leased(
  p_workspace_id uuid default null,
  p_exclude_job_types text[] default null,
  p_include_job_types text[] default null,
  p_lease_seconds integer default 120
)
returns setof public.outbox_jobs
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := now();
  v_lease interval := make_interval(secs => greatest(coalesce(p_lease_seconds, 120), 5));
begin
  return query
    with candidate as (
      select id
      from public.outbox_jobs
      where (
          status = 'pending'
          or (status = 'rate_limited' and (retry_after is null or retry_after <= v_now))
        )
        and scheduled_at <= v_now
        and (p_workspace_id is null or workspace_id = p_workspace_id)
        and (
          case
            when p_include_job_types is not null
                 and array_length(p_include_job_types, 1) is not null
              then job_type = any(p_include_job_types)
            when p_exclude_job_types is not null
                 and array_length(p_exclude_job_types, 1) is not null
              then job_type <> all(p_exclude_job_types)
            else true
          end
        )
      order by priority asc, scheduled_at asc
      limit 1
      for update skip locked
    )
    update public.outbox_jobs j
    set
      status = 'running',
      started_at = v_now,
      attempt_count = j.attempt_count + 1,
      lease_token = gen_random_uuid(),
      lease_expires_at = v_now + v_lease
    from candidate
    where j.id = candidate.id
    returning j.*;
end;
$$;

-- ─── Claim: realtime picker + fencing token ──────────────────────────────────
-- Same predicate as claim_next_realtime_outbox_job
-- (20260721000000_outbox_realtime_lane_campaign_guard.sql). Lanes are reworked
-- in BORD-1090; this only adds the lease.
create or replace function public.claim_next_realtime_outbox_job_leased(
  p_workspace_id uuid default null,
  p_lease_seconds integer default 120
)
returns setof public.outbox_jobs
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := now();
  v_lease interval := make_interval(secs => greatest(coalesce(p_lease_seconds, 120), 5));
begin
  return query
    with candidate as (
      select id
      from public.outbox_jobs
      where (
          status = 'pending'
          or (status = 'rate_limited' and (retry_after is null or retry_after <= v_now))
        )
        and scheduled_at <= v_now
        and (p_workspace_id is null or workspace_id = p_workspace_id)
        and (
          (
            job_type = 'process_webhook_event'
            and payload->>'topic' in ('messages', 'user_preferences')
          )
          or (
            job_type = 'message.dispatch'
            and (
              (
                payload ? 'sendMode'
                and payload->>'sendMode' <> 'template'
              )
              or (
                payload->>'sendMode' = 'template'
                and not (
                  payload ? 'campaignId'
                  or payload ? 'campaignRecipientId'
                  or payload ? 'batchKey'
                  or lower(coalesce(payload->>'macroTag', '')) = 'campaign'
                )
              )
            )
          )
          or job_type = 'message.reaction.dispatch'
        )
      order by priority asc, scheduled_at asc
      limit 1
      for update skip locked
    )
    update public.outbox_jobs j
    set
      status = 'running',
      started_at = v_now,
      attempt_count = j.attempt_count + 1,
      lease_token = gen_random_uuid(),
      lease_expires_at = v_now + v_lease
    from candidate
    where j.id = candidate.id
    returning j.*;
end;
$$;

-- ─── Heartbeat ───────────────────────────────────────────────────────────────
-- Extends the lease while the job runs. Returns the new expiry, or NULL when
-- the caller no longer holds the lease (fail closed).
create or replace function public.heartbeat_outbox_job_lease(
  p_job_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer default 120
)
returns timestamptz
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_expires_at timestamptz;
begin
  if p_job_id is null or p_lease_token is null then
    return null;
  end if;

  update public.outbox_jobs
  set lease_expires_at = now() + make_interval(secs => greatest(coalesce(p_lease_seconds, 120), 5))
  where id = p_job_id
    and status = 'running'
    and lease_token = p_lease_token
  returning lease_expires_at into v_expires_at;

  return v_expires_at;
end;
$$;

-- ─── Complete ────────────────────────────────────────────────────────────────
-- Zero rows returned = the lease was lost (expired and re-claimed, cancelled,
-- or already finished). The caller must not treat that as success.
create or replace function public.complete_outbox_job_leased(
  p_job_id uuid,
  p_lease_token uuid
)
returns setof public.outbox_jobs
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_job_id is null or p_lease_token is null then
    return;
  end if;

  return query
    update public.outbox_jobs j
    set
      status = 'completed',
      finished_at = now(),
      last_error = null,
      lease_token = null,
      lease_expires_at = null
    where j.id = p_job_id
      and j.status = 'running'
      and j.lease_token = p_lease_token
    returning j.*;
end;
$$;

-- ─── Fail: retry / rate_limited / dead_letter ────────────────────────────────
-- The worker decides the outcome (apps/worker/src/retry-policy.ts); this
-- function applies it atomically and only while the caller holds the lease.
--   retry        → pending at p_retry_at (attempt stays counted)
--   rate_limited → rate_limited until p_retry_at; the claim's attempt_count
--                  bump is refunded and the rate-limit counter (attempts) is
--                  incremented, so rate-limit bounces never consume real
--                  attempts (WRK-07)
--   dead_letter  → terminal, last error recorded
-- retry_deadline_at keeps its first value (coalesce).
create or replace function public.fail_outbox_job_leased(
  p_job_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_error text,
  p_retry_at timestamptz default null,
  p_retry_deadline_at timestamptz default null
)
returns setof public.outbox_jobs
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_error text := left(coalesce(nullif(p_error, ''), 'unknown worker failure'), 4000);
begin
  if p_outcome is null or p_outcome not in ('retry', 'rate_limited', 'dead_letter') then
    raise exception using
      errcode = '22023',
      message = 'fail_outbox_job_leased: p_outcome must be retry, rate_limited or dead_letter';
  end if;

  if p_outcome in ('retry', 'rate_limited') and p_retry_at is null then
    raise exception using
      errcode = '22023',
      message = 'fail_outbox_job_leased: p_retry_at is required for retry and rate_limited';
  end if;

  if p_job_id is null or p_lease_token is null then
    return;
  end if;

  if p_outcome = 'retry' then
    return query
      update public.outbox_jobs j
      set
        status = 'pending',
        finished_at = null,
        scheduled_at = p_retry_at,
        retry_after = null,
        last_error = v_error,
        retry_deadline_at = coalesce(j.retry_deadline_at, p_retry_deadline_at),
        lease_token = null,
        lease_expires_at = null
      where j.id = p_job_id
        and j.status = 'running'
        and j.lease_token = p_lease_token
      returning j.*;
  elsif p_outcome = 'rate_limited' then
    return query
      update public.outbox_jobs j
      set
        status = 'rate_limited',
        retry_after = p_retry_at,
        attempt_count = greatest(j.attempt_count - 1, 0),
        attempts = j.attempts + 1,
        last_error = v_error,
        retry_deadline_at = coalesce(j.retry_deadline_at, p_retry_deadline_at),
        lease_token = null,
        lease_expires_at = null
      where j.id = p_job_id
        and j.status = 'running'
        and j.lease_token = p_lease_token
      returning j.*;
  else
    return query
      update public.outbox_jobs j
      set
        status = 'dead_letter',
        finished_at = now(),
        retry_after = null,
        last_error = v_error,
        lease_token = null,
        lease_expires_at = null
      where j.id = p_job_id
        and j.status = 'running'
        and j.lease_token = p_lease_token
      returning j.*;
  end if;
end;
$$;

-- ─── Lease sweep ─────────────────────────────────────────────────────────────
-- Re-queues only EXPIRED leases (replaces the fixed 10-minute age rule of
-- release_stuck_outbox_jobs for leased rows). A lease is authoritative when
-- lease_expires_at > started_at, i.e. it was set by a *_leased claim for the
-- current run. Rows claimed by the legacy pickers (no lease, or a stale lease
-- from an earlier run) keep the legacy rule started_at + p_legacy_max_age.
-- Exhausted rows are dead-lettered with the reason recorded.
create or replace function public.release_expired_outbox_leases(
  p_legacy_max_age interval default interval '10 minutes'
)
returns table (
  released_count integer,
  dead_lettered_count integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := now();
  v_legacy_max_age interval := coalesce(p_legacy_max_age, interval '10 minutes');
  v_released integer := 0;
  v_dead_lettered integer := 0;
begin
  with expired as (
    select id
    from public.outbox_jobs
    where status = 'running'
      and started_at is not null
      and (
        case
          when lease_expires_at is not null and lease_expires_at > started_at
            then lease_expires_at
          else started_at + v_legacy_max_age
        end
      ) < v_now
      and attempt_count < max_attempts
    for update skip locked
  ),
  released as (
    update public.outbox_jobs j
    set
      status = 'pending',
      started_at = null,
      retry_after = null,
      last_error = format(
        'lease expired; released for retry (attempts=%s/%s)',
        j.attempt_count,
        j.max_attempts
      ),
      lease_token = null,
      lease_expires_at = null
    from expired
    where j.id = expired.id
    returning j.id
  )
  select count(*)::integer into v_released from released;

  with exhausted as (
    select id
    from public.outbox_jobs
    where status = 'running'
      and started_at is not null
      and (
        case
          when lease_expires_at is not null and lease_expires_at > started_at
            then lease_expires_at
          else started_at + v_legacy_max_age
        end
      ) < v_now
      and attempt_count >= max_attempts
    for update skip locked
  ),
  dead_lettered as (
    update public.outbox_jobs j
    set
      status = 'dead_letter',
      finished_at = v_now,
      retry_after = null,
      last_error = format(
        'lease expired after %s attempts (max %s); dead-lettered',
        j.attempt_count,
        j.max_attempts
      ),
      lease_token = null,
      lease_expires_at = null
    from exhausted
    where j.id = exhausted.id
    returning j.id
  )
  select count(*)::integer into v_dead_lettered from dead_lettered;

  return query select v_released, v_dead_lettered;
end;
$$;

-- Service role only. Supabase default privileges grant EXECUTE on new public
-- functions to anon/authenticated, so revoke explicitly.
revoke all on function public.claim_next_outbox_job_leased(uuid, text[], text[], integer) from public, anon, authenticated;
revoke all on function public.claim_next_realtime_outbox_job_leased(uuid, integer) from public, anon, authenticated;
revoke all on function public.heartbeat_outbox_job_lease(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.complete_outbox_job_leased(uuid, uuid) from public, anon, authenticated;
revoke all on function public.fail_outbox_job_leased(uuid, uuid, text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.release_expired_outbox_leases(interval) from public, anon, authenticated;

grant execute on function public.claim_next_outbox_job_leased(uuid, text[], text[], integer) to service_role;
grant execute on function public.claim_next_realtime_outbox_job_leased(uuid, integer) to service_role;
grant execute on function public.heartbeat_outbox_job_lease(uuid, uuid, integer) to service_role;
grant execute on function public.complete_outbox_job_leased(uuid, uuid) to service_role;
grant execute on function public.fail_outbox_job_leased(uuid, uuid, text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.release_expired_outbox_leases(interval) to service_role;

-- Close the legacy queue functions too (review of #1607/#1608, B1). They
-- predate the revoke convention and were callable with the public anon key:
-- release_stuck_outbox_jobs('0 seconds') would push every live lease back to
-- pending (double execution under the new heartbeats) and
-- claim_next_outbox_job() returns full payloads. Only the worker (service
-- role) calls them. BORD-1085 / #1607 applies the same revoke; repeating it
-- here keeps this migration safe on its own (re-revoking is a no-op), and the
-- loop covers any overload that drifted in production.
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in (
        'claim_next_outbox_job',
        'claim_next_realtime_outbox_job',
        'release_stuck_outbox_jobs'
      )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
