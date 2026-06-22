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
begin;

-- ─── BORD: distinguish user-defined labels from auto-generated ones ───
-- The /inbox label filter pane renders every row in conversation_labels for the
-- workspace. Automation (CTWA 'meta' attribution backfills, campaign
-- `tag_conversation` route actions) creates labels in the same table with the
-- same shape as operator-created labels, so the filter pane fills up with
-- machine-generated tags (e.g. 'meta', campaign tag names) that operators never
-- chose. There was no column marking provenance.
--
-- Add an explicit `source` so the filter pane can show only operator-defined
-- labels while the labels themselves (and their badges on conversations) are
-- preserved. No labels are deleted.

alter table public.conversation_labels
  add column if not exists source text not null default 'user';

alter table public.conversation_labels
  drop constraint if exists conversation_labels_source_check;

alter table public.conversation_labels
  add constraint conversation_labels_source_check
  check (source in ('user', 'system'));

-- ── Backfill existing auto-generated labels as system ──────────────────────

-- 1. CTWA attribution label (created by the *_ctwa_*backfill migrations).
update public.conversation_labels
set source = 'system'
where source <> 'system'
  and name = 'meta'
  and color = '#1877F2';

-- 2. Campaign `tag_conversation` route-action labels. Campaign response routes
--    live in campaigns.metadata (jsonb). Any label whose name appears as a
--    labelName / tagLabel string anywhere in that workspace's campaign metadata
--    was created (or would be created) by automation, so mark it system.
--    Scoped per-workspace so a name reused as a genuine operator label in a
--    different workspace is unaffected.
with campaign_label_names as (
  select distinct
    c.workspace_id,
    btrim(name_value #>> '{}') as label_name
  from public.campaigns c
  cross join lateral jsonb_path_query(
    c.metadata,
    'strict $.**.labelName ? (@.type() == "string")'
  ) as name_value
  where c.metadata is not null
), all_campaign_label_names as (
  select workspace_id, label_name from campaign_label_names
  where label_name is not null and label_name <> ''
)
update public.conversation_labels lbl
set source = 'system'
from all_campaign_label_names n
where lbl.source <> 'system'
  and lbl.workspace_id = n.workspace_id
  and lbl.name = n.label_name;

comment on column public.conversation_labels.source is
  'BORD: label provenance — ''user'' (operator-created via label picker) or ''system'' (auto-created by automation: CTWA attribution, campaign tag_conversation actions). The /inbox filter pane shows only ''user'' labels; ''system'' labels still render as badges on conversations they are attached to.';

commit;
-- Verification
SELECT 'claim_next_outbox_job' AS check_name, EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'claim_next_outbox_job') AS exists UNION ALL SELECT 'conversation_labels.source', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'conversation_labels' AND column_name = 'source');
