-- BORD: protect realtime inbox/dispatch capacity from campaign and status floods.
--
-- 2026-07-21 incident: 4,000 staged campaign message.dispatch rows were activated
-- at priority 5, ahead of priority-10 inbound webhooks and realtime replies. The
-- sends then emitted a status storm. Inbound webhook queue wait reached 4-9 min,
-- a deterministic campaign acknowledgement waited 9.8 min, and priority-55 GBCA
-- work remained unclaimed.
--
-- This bridge migration does two narrowly-scoped things before the event-backbone
-- architecture lands:
-- 1. Adds an atomic realtime-only picker for reserved worker loops. It admits
--    actual inbound/user-preference webhooks plus customer-visible outbound work,
--    including non-campaign transactional templates. It excludes delivery-status
--    receipts and campaign/batch templates regardless of numeric priority.
-- 2. Enforces the canonical campaign template priority floor (40, kept in sync
--    with packages/database/src/outbox-priorities.ts TEMPLATE_DISPATCH) and blocks
--    activation of campaign template rows while the campaign is paused/inert.

create or replace function public.claim_next_realtime_outbox_job(
  p_workspace_id uuid default null
)
returns setof public.outbox_jobs
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := timezone('utc', now());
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
      attempt_count = j.attempt_count + 1
    from candidate
    where j.id = candidate.id
    returning j.*;
end;
$$;

revoke all on function public.claim_next_realtime_outbox_job(uuid) from public;
revoke all on function public.claim_next_realtime_outbox_job(uuid) from anon, authenticated;
grant execute on function public.claim_next_realtime_outbox_job(uuid) to service_role;

create index concurrently if not exists idx_outbox_jobs_realtime_due
  on public.outbox_jobs (priority, scheduled_at)
  where status in ('pending', 'rate_limited')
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
    );

-- The concurrent index must run outside a transaction. Everything that changes
-- campaign eligibility below is kept atomic so workers cannot race between
-- cleanup, constraint validation, and trigger installation.
begin;

-- Stop any currently eligible rows whose campaign is still paused/inert. This
-- closes the exact out-of-band activation state observed on 2026-07-21.
update public.outbox_jobs j
set
  status = 'cancelled',
  finished_at = timezone('utc', now()),
  last_error = 'campaign_paused_during_realtime_guard_rollout',
  updated_at = timezone('utc', now())
from public.campaigns c
where j.job_type = 'message.dispatch'
  and j.payload->>'sendMode' = 'template'
  and j.payload ? 'campaignId'
  and nullif(j.payload->>'campaignId', '') = c.id::text
  and c.workspace_id = j.workspace_id
  and c.status not in ('scheduled', 'running')
  and j.status in ('pending', 'rate_limited');

-- Quarantine campaign-marked eligible rows whose campaign reference is missing,
-- malformed, orphaned, or cross-workspace. The trigger below fails these closed
-- on future writes; this cleanup makes the constraint fully valid for existing
-- active rows without rewriting historical terminal evidence.
update public.outbox_jobs j
set
  status = 'cancelled',
  finished_at = timezone('utc', now()),
  last_error = 'campaign_reference_invalid_during_realtime_guard_rollout',
  updated_at = timezone('utc', now())
where j.job_type = 'message.dispatch'
  and j.payload->>'sendMode' = 'template'
  and (
    j.payload ? 'campaignId'
    or j.payload ? 'campaignRecipientId'
    or lower(coalesce(j.payload->>'macroTag', '')) = 'campaign'
  )
  and j.status in ('pending', 'rate_limited')
  and not exists (
    select 1
    from public.campaigns c
    where c.id::text = nullif(j.payload->>'campaignId', '')
      and c.workspace_id = j.workspace_id
  );

-- Normalize only currently eligible sends for active campaigns. Historical
-- completed/cancelled rows keep their incident evidence. Existing running rows
-- are already leased and cannot be safely unclaimed by a migration.
update public.outbox_jobs j
set
  priority = greatest(j.priority, 40),
  updated_at = timezone('utc', now())
from public.campaigns c
where j.job_type = 'message.dispatch'
  and j.payload->>'sendMode' = 'template'
  and j.payload ? 'campaignId'
  and nullif(j.payload->>'campaignId', '') = c.id::text
  and c.workspace_id = j.workspace_id
  and c.status in ('scheduled', 'running')
  and j.status in ('pending', 'rate_limited')
  and j.priority < 40;

-- A running send is already leased and cannot be cancelled safely. Raising its
-- stored priority has no scheduling effect, but guarantees the validated floor
-- remains true if rollout overlaps a campaign already in flight.
update public.outbox_jobs j
set
  priority = greatest(j.priority, 40),
  updated_at = timezone('utc', now())
where j.job_type = 'message.dispatch'
  and j.payload->>'sendMode' = 'template'
  and (
    j.payload ? 'campaignId'
    or j.payload ? 'campaignRecipientId'
    or lower(coalesce(j.payload->>'macroTag', '')) = 'campaign'
  )
  and j.status = 'running'
  and j.priority < 40;

alter table public.outbox_jobs
  drop constraint if exists outbox_campaign_template_priority_floor;

alter table public.outbox_jobs
  add constraint outbox_campaign_template_priority_floor
  check (
    not (
      job_type = 'message.dispatch'
      and payload->>'sendMode' = 'template'
      and (
        payload ? 'campaignId'
        or payload ? 'campaignRecipientId'
        or lower(coalesce(payload->>'macroTag', '')) = 'campaign'
      )
      and status in ('pending', 'running', 'rate_limited')
    )
    or priority >= 40
  ) not valid;

alter table public.outbox_jobs
  validate constraint outbox_campaign_template_priority_floor;

create or replace function public.guard_campaign_dispatch_activation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_campaign_id uuid;
begin
  if new.job_type <> 'message.dispatch'
     or new.payload->>'sendMode' <> 'template'
     or not (
       new.payload ? 'campaignId'
       or new.payload ? 'campaignRecipientId'
       or lower(coalesce(new.payload->>'macroTag', '')) = 'campaign'
     )
     or new.status not in ('pending', 'running', 'rate_limited')
     or (
       tg_op = 'UPDATE'
       and new.job_type is not distinct from old.job_type
       and old.status is not distinct from new.status
       and new.priority is not distinct from old.priority
       and new.payload is not distinct from old.payload
       and new.workspace_id is not distinct from old.workspace_id
     )
  then
    return new;
  end if;

  if nullif(new.payload->>'campaignId', '') is null then
    raise exception using
      errcode = '23514',
      message = 'campaign_dispatch_requires_campaign_id';
  end if;

  begin
    v_campaign_id := nullif(new.payload->>'campaignId', '')::uuid;
  exception
    when invalid_text_representation then
      raise exception using
        errcode = '23514',
        message = 'campaign_dispatch_invalid_campaign_id';
  end;

  if v_campaign_id is null or not exists (
    select 1
    from public.campaigns c
    where c.id = v_campaign_id
      and c.workspace_id = new.workspace_id
      and c.status in ('scheduled', 'running')
  ) then
    -- If a leased send fails after the campaign was paused/cancelled, suppress
    -- its retry instead of throwing and leaving the row running until lease
    -- recovery. A successful running -> completed transition skips this guard.
    if tg_op = 'UPDATE'
       and old.status = 'running'
       and new.status in ('pending', 'rate_limited')
    then
      new.status := 'cancelled';
      new.finished_at := timezone('utc', now());
      new.retry_after := null;
      new.last_error := 'campaign_became_inactive';
      new.updated_at := timezone('utc', now());
      return new;
    end if;

    raise exception using
      errcode = '23514',
      message = 'campaign_dispatch_requires_active_campaign';
  end if;

  return new;
end;
$$;

revoke all on function public.guard_campaign_dispatch_activation() from public;
revoke all on function public.guard_campaign_dispatch_activation() from anon, authenticated;

drop trigger if exists trg_guard_campaign_dispatch_activation
  on public.outbox_jobs;

create trigger trg_guard_campaign_dispatch_activation
before insert or update of job_type, status, priority, payload, workspace_id on public.outbox_jobs
for each row
execute function public.guard_campaign_dispatch_activation();

create or replace function public.cancel_inactive_campaign_dispatches()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if old.status is distinct from new.status
     and new.status not in ('scheduled', 'running')
  then
    update public.outbox_jobs j
    set
      status = 'cancelled',
      finished_at = timezone('utc', now()),
      last_error = 'campaign_became_inactive',
      updated_at = timezone('utc', now())
    where j.workspace_id = new.workspace_id
      and j.job_type = 'message.dispatch'
      and j.payload->>'sendMode' = 'template'
      and j.payload->>'campaignId' = new.id::text
      and j.status in ('pending', 'rate_limited');
  end if;

  return new;
end;
$$;

revoke all on function public.cancel_inactive_campaign_dispatches() from public;
revoke all on function public.cancel_inactive_campaign_dispatches() from anon, authenticated;

drop trigger if exists trg_cancel_inactive_campaign_dispatches
  on public.campaigns;

create trigger trg_cancel_inactive_campaign_dispatches
after update of status on public.campaigns
for each row
execute function public.cancel_inactive_campaign_dispatches();

commit;
