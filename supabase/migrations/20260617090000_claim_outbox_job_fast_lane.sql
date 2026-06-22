-- Migration: claim_next_outbox_job — optional job-type exclusion (fast-lane reservation)
--
-- BORD: worker fast-lane reservation. All worker dispatch loops claim from a
-- single queue ordered by (priority ASC, scheduled_at ASC). Slow LLM jobs
-- (connector.draft_run, connector.proactive_draft, agent.run,
-- campaign.responder.draft) hold a loop for 30-60s each. Under a campaign that
-- generates a proactive draft per inbound (~35/min), these can occupy EVERY
-- loop simultaneously and starve the fast critical-path jobs (process_webhook_event
-- inbound persistence, message.dispatch outbound sends) — priority ordering does
-- NOT preempt an already-running 60s job, so high-priority webhooks wait a full
-- slow-job duration for a free loop. This is the same starvation class as the
-- 2026-05-05 outage documented in packages/database/src/outbox-priorities.ts.
--
-- Fix: let a reserved subset of loops claim ONLY fast jobs by excluding the slow
-- job types. A new optional p_exclude_job_types argument keeps the existing
-- (priority, scheduled_at) semantics but skips candidates whose job_type is in the
-- exclusion set. Backward compatible: NULL/empty = identical to prior behaviour.
--
-- Parameters:
--   p_workspace_id     - optional workspace filter; NULL = all workspaces
--   p_exclude_job_types - optional text[] of job_types to skip; NULL/empty = none

create or replace function public.claim_next_outbox_job(
  p_workspace_id uuid default null,
  p_exclude_job_types text[] default null
)
returns setof outbox_jobs
language plpgsql
security definer
as $$
declare
  v_now timestamptz := timezone('utc', now());
begin
  return query
    with candidate as (
      select id
      from outbox_jobs
      where (
          status = 'pending'
          or (status = 'rate_limited' and (retry_after is null or retry_after <= v_now))
        )
        and scheduled_at <= v_now
        and (p_workspace_id is null or workspace_id = p_workspace_id)
        and (
          p_exclude_job_types is null
          or array_length(p_exclude_job_types, 1) is null
          or job_type <> all(p_exclude_job_types)
        )
      order by priority asc, scheduled_at asc
      limit 1
      for update skip locked
    )
    update outbox_jobs j
    set
      status       = 'running',
      started_at   = v_now,
      attempt_count = j.attempt_count + 1
    from candidate
    where j.id = candidate.id
    returning j.*;
end;
$$;

-- PostgREST resolves overloads by argument names; CREATE OR REPLACE with a new
-- DEFAULT arg keeps the old 1-arg call shape working (named-arg PGRST203 ambiguity
-- only arises if BOTH a 1-arg and 2-arg signature exist — here we replace in place,
-- so there is a single function with an optional second parameter). Drop any stale
-- 1-arg signature defensively in case a prior deploy created a distinct overload.
do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_next_outbox_job'
      and pg_get_function_identity_arguments(p.oid) = 'p_workspace_id uuid'
  ) then
    drop function public.claim_next_outbox_job(uuid);
  end if;
end$$;

grant execute on function public.claim_next_outbox_job(uuid, text[]) to service_role;
