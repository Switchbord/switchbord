# Worker realtime lane and campaign guard rollout

Release: v0.18.131

## Why

On 2026-07-21, 4,000 campaign `message.dispatch` jobs were activated at priority 5. Because outbox claims sort by `priority ASC, scheduled_at ASC`, these bulk jobs ran ahead of priority-10 inbound webhooks and realtime replies. Their Meta receipts then created a priority-10 status storm. Observed impact:

- inbound webhook queue waits: 4–9 minutes;
- one deterministic acknowledgement: 9m50s queue wait;
- downstream `connector.proactive_draft` jobs remained unclaimed until the realtime/status wave drained.

## Mandatory rollout order

1. Confirm there is no campaign launch in progress.
2. Apply the transactional guard migration
   `supabase/migrations/20260721000000_outbox_realtime_lane_campaign_guard.sql`.
3. Apply the standalone non-transactional index migration
   `supabase/migrations/20260721000001_outbox_realtime_lane_index.sql`.
4. Verify the new RPC, guards, and index exist before worker deployment:

```sql
select to_regprocedure('public.claim_next_realtime_outbox_job(uuid)');
select conname, convalidated
from pg_constraint
where conrelid = 'public.outbox_jobs'::regclass
  and conname = 'outbox_campaign_template_priority_floor';
select tgname
from pg_trigger
where tgrelid in ('public.outbox_jobs'::regclass, 'public.campaigns'::regclass)
  and not tgisinternal
  and tgname in (
    'trg_guard_campaign_dispatch_activation',
    'trg_cancel_inactive_campaign_dispatches'
  );
select indexname
from pg_indexes
where schemaname = 'public'
  and tablename = 'outbox_jobs'
  and indexname = 'idx_outbox_jobs_realtime_due';
```

Expected: RPC present, constraint `convalidated = true`, both triggers present,
and the realtime partial index present.

5. Deploy the worker commit containing build marker `realtime-lane-campaign-guard-v018131`.
6. Verify startup logs show the new build marker and non-zero configured realtime reservation. The last verified production settings were 30 total loops, 8 reserved fast/realtime loops, and 3 reserved slow loops; re-check live values before declaring success.
7. Observe queue latency for at least 15 minutes. During a campaign/status burst, actual inbound `messages` and non-campaign realtime dispatch should continue to claim through reserved realtime loops.

Do not deploy the worker before the migration. Reserved realtime loops and the Realtime wake path call the new RPC; deploying first would cause those loops to back off on a missing-function error.

Pausing a campaign terminally cancels its still-eligible template dispatch rows.
This matches the current API lifecycle: paused campaigns cannot be relaunched or
rescheduled. A future resume feature must explicitly define job revival semantics
instead of relying on the current dedupe keys.

## Read-only verification queries

```sql
select now() utc_now,
  count(*) filter (where status='pending' and job_type='process_webhook_event') webhook_pending,
  count(*) filter (where status='pending' and job_type='message.dispatch' and priority <= 10) realtime_pending,
  count(*) filter (where status='pending' and job_type='connector.proactive_draft') draft_pending,
  min(scheduled_at) filter (where status='pending' and job_type='process_webhook_event') oldest_webhook,
  min(scheduled_at) filter (where status='pending' and job_type='connector.proactive_draft') oldest_draft
from public.outbox_jobs;
```

Campaign rows must not become eligible below priority 40:

```sql
select count(*)
from public.outbox_jobs
where job_type='message.dispatch'
  and payload->>'sendMode'='template'
  and (
    payload ? 'campaignId'
    or payload ? 'campaignRecipientId'
    or lower(coalesce(payload->>'macroTag',''))='campaign'
  )
  and status in ('pending','running','rate_limited')
  and priority < 40;
```

Expected: `0`.

## Rollback

Worker rollback:

1. Redeploy the previous known-good worker commit.
2. Leave the database priority floor and campaign-state guards installed unless they demonstrably block a legitimate flow; they prevent the incident’s unsafe direct-activation state independently of the worker picker.

If the new RPC itself must be disabled after the worker is rolled back:

```sql
drop function if exists public.claim_next_realtime_outbox_job(uuid);
drop index concurrently if exists public.idx_outbox_jobs_realtime_due;
```

Only if the campaign guards cause a proven compatibility issue, and only after stopping campaign launches:

```sql
drop trigger if exists trg_guard_campaign_dispatch_activation on public.outbox_jobs;
drop trigger if exists trg_cancel_inactive_campaign_dispatches on public.campaigns;
drop function if exists public.guard_campaign_dispatch_activation();
drop function if exists public.cancel_inactive_campaign_dispatches();
alter table public.outbox_jobs
  drop constraint if exists outbox_campaign_template_priority_floor;
```

Do not run rollback SQL speculatively. Preserve the floor/guards when possible and roll back worker code first.

## GBCA recovery note

This bridge protects new inbound/realtime work; it does not erase an existing GBCA backlog. Before increasing slow-lane capacity, cancel or suppress stale proactive-draft jobs using the product’s staleness/conversation-state gates. Scaling a large stale queue can create obsolete replies and unnecessary model cost.
