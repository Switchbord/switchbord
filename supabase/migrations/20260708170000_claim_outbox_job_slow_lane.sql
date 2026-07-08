-- Migration: claim_next_outbox_job — optional job-type inclusion (slow-lane reservation)
--
-- BORD: proactive-draft starvation fix (2026-07-08 incident). The claim picker is
-- strict (priority ASC, scheduled_at ASC). A large lower-priority backlog that
-- refills continuously (e.g. a Meta-rate-limited campaign's ~1.6k message.dispatch
-- jobs at priority 30, paced at ~15/min for hours) means a HIGHER-numbered
-- priority tier (connector.proactive_draft at 55) is NEVER reached: every claim
-- finds an eligible priority-30 job first. Observed in prod 2026-07-08: 1,523
-- proactive-draft jobs pending with attempt_count=0 for 6 hours — GB-Agent draft
-- generation (and therefore auto-response) fully dead while the campaign drained.
--
-- The existing fast-lane reservation (p_exclude_job_types, 20260617090000) solves
-- the inverse problem (slow LLM jobs starving fast dispatch). This migration adds
-- the symmetric p_include_job_types so a reserved subset of worker loops can claim
-- ONLY the slow LLM job types, guaranteeing draft-generation capacity regardless
-- of how deep the fast/dispatch backlog is.
--
-- Parameters:
--   p_workspace_id      - optional workspace filter; NULL = all workspaces
--   p_exclude_job_types - optional text[] of job_types to skip; NULL/empty = none
--   p_include_job_types - optional text[] of job_types to allow exclusively;
--                         NULL/empty = no restriction. When both are provided,
--                         include wins (exclude is ignored) — a loop is either
--                         a fast lane (exclude) or a slow lane (include), never both.

create or replace function public.claim_next_outbox_job(
  p_workspace_id uuid default null,
  p_exclude_job_types text[] default null,
  p_include_job_types text[] default null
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

-- Replace-in-place keeps a single function with optional parameters, so the
-- existing 1-arg and 2-arg call shapes keep resolving (PGRST203 ambiguity only
-- arises with genuinely distinct overloads). Drop stale narrower signatures
-- defensively in case a prior deploy created distinct overloads.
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
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_next_outbox_job'
      and pg_get_function_identity_arguments(p.oid) = 'p_workspace_id uuid, p_exclude_job_types text[]'
  ) then
    drop function public.claim_next_outbox_job(uuid, text[]);
  end if;
end$$;

grant execute on function public.claim_next_outbox_job(uuid, text[], text[]) to service_role;
