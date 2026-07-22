\set ON_ERROR_STOP on

create role service_role;
create role anon;
create role authenticated;

create type public.outbox_job_status as enum (
  'pending','running','completed','failed','rate_limited','cancelled'
);
create type public.campaign_status as enum (
  'draft','scheduled','running','paused','completed','cancelled','failed','archived'
);

create table public.campaigns (
  id uuid primary key,
  workspace_id uuid not null,
  status public.campaign_status not null
);

create table public.outbox_jobs (
  id uuid primary key,
  workspace_id uuid not null,
  channel_id uuid,
  job_type text not null,
  status public.outbox_job_status not null,
  priority smallint not null,
  scheduled_at timestamptz not null,
  started_at timestamptz,
  finished_at timestamptz,
  attempt_count integer not null default 0,
  max_attempts integer not null default 10,
  dedupe_key text,
  payload jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  last_error text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  retry_after timestamptz,
  attempts integer not null default 0,
  trace_id uuid,
  idempotency_key text
);

insert into public.campaigns(id,workspace_id,status) values
 ('00000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','paused'),
 ('00000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','running');

-- Existing incident rows before migration: paused campaign priority 5 should be cancelled;
-- active campaign priority 5 should be normalized to 40.
insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload) values
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','message.dispatch','pending',5,now()-interval '5m',jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000001')),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','message.dispatch','pending',5,now()-interval '5m',jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000002')),
 ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','message.dispatch','running',5,now()-interval '5m',jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000002'));

\i supabase/migrations/20260721000000_outbox_realtime_lane_campaign_guard.sql
\i supabase/migrations/20260721000001_outbox_realtime_lane_index.sql
\i supabase/migrations/20260515000000_release_stuck_outbox_jobs.sql

DO $$
BEGIN
	IF has_function_privilege('anon', 'public.claim_next_realtime_outbox_job(uuid)', 'EXECUTE') THEN
		RAISE EXCEPTION 'anon unexpectedly has realtime claim EXECUTE';
	END IF;
	IF has_function_privilege('authenticated', 'public.claim_next_realtime_outbox_job(uuid)', 'EXECUTE') THEN
		RAISE EXCEPTION 'authenticated unexpectedly has realtime claim EXECUTE';
	END IF;
	IF NOT has_function_privilege('service_role', 'public.claim_next_realtime_outbox_job(uuid)', 'EXECUTE') THEN
		RAISE EXCEPTION 'service_role lacks realtime claim EXECUTE';
	END IF;
  IF NOT EXISTS (
    select 1 from public.outbox_jobs
    where id='20000000-0000-0000-0000-000000000001'
      and status='cancelled'
      and last_error='campaign_paused_during_realtime_guard_rollout'
  ) THEN RAISE EXCEPTION 'paused incident row was not cancelled'; END IF;
  IF NOT EXISTS (
    select 1 from public.outbox_jobs
    where id='20000000-0000-0000-0000-000000000002'
      and status='pending' and priority=40
  ) THEN RAISE EXCEPTION 'active incident row was not normalized'; END IF;
  IF NOT EXISTS (
    select 1 from public.outbox_jobs
    where id='20000000-0000-0000-0000-000000000003'
      and status='running' and priority=40
  ) THEN RAISE EXCEPTION 'running incident row was not normalized'; END IF;
END $$;

-- Add realtime/status/freeform/transactional/campaign/slow candidates. Realtime claim must
-- choose inbound despite status/campaign numeric priority 1.
insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload) values
 ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','process_webhook_event','pending',1,now()-interval '10m',jsonb_build_object('topic','message_status')),
 ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','process_webhook_event','pending',10,now()-interval '1m',jsonb_build_object('topic','messages')),
 ('30000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','message.dispatch','pending',10,now()-interval '30s',jsonb_build_object('sendMode','freeform')),
 ('30000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','message.dispatch','pending',20,now()-interval '20s',jsonb_build_object('sendMode','template')),
 ('30000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000001','connector.proactive_draft','pending',1,now()-interval '20m','{}');

DO $$
DECLARE v_id uuid;
BEGIN
  select id into v_id from public.claim_next_realtime_outbox_job(null);
  IF v_id <> '30000000-0000-0000-0000-000000000002'::uuid THEN
    RAISE EXCEPTION 'expected inbound first, got %', v_id;
  END IF;
  select id into v_id from public.claim_next_realtime_outbox_job(null);
  IF v_id <> '30000000-0000-0000-0000-000000000003'::uuid THEN
    RAISE EXCEPTION 'expected freeform second, got %', v_id;
  END IF;
  select id into v_id from public.claim_next_realtime_outbox_job(null);
  IF v_id <> '30000000-0000-0000-0000-000000000004'::uuid THEN
    RAISE EXCEPTION 'expected transactional template third, got %', v_id;
  END IF;
END $$;

-- Guard must reject paused activation and priority inversion for active campaigns.
DO $$
BEGIN
  BEGIN
    insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload)
    values('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','message.dispatch','pending',40,now(),jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000001'));
    RAISE EXCEPTION 'paused campaign activation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'campaign_dispatch_requires_active_campaign' THEN RAISE; END IF;
  END;
  BEGIN
    insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload)
    values('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','message.dispatch','pending',5,now(),jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000002'));
    RAISE EXCEPTION 'priority inversion unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    IF position('outbox_campaign_template_priority_floor' in SQLERRM)=0 THEN RAISE; END IF;
  END;
  BEGIN
    insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload)
    values('40000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','message.dispatch','pending',40,now(),jsonb_build_object('sendMode','template','macroTag','campaign'));
    RAISE EXCEPTION 'campaign marker without campaignId unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'campaign_dispatch_requires_campaign_id' THEN RAISE; END IF;
  END;
  BEGIN
    insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload)
    values('40000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000099','message.dispatch','pending',40,now(),jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000002'));
    RAISE EXCEPTION 'cross-workspace campaign reference unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'campaign_dispatch_requires_active_campaign' THEN RAISE; END IF;
  END;
END $$;

-- A direct UPDATE cannot lower an already-eligible active campaign row below the floor.
insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload)
values('40000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','message.dispatch','pending',40,now(),jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000002'));
DO $$
BEGIN
  BEGIN
    update public.outbox_jobs set priority=5 where id='40000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'priority downgrade unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    IF position('outbox_campaign_template_priority_floor' in SQLERRM)=0 THEN RAISE; END IF;
  END;
END $$;

-- Pausing an active campaign must cancel its pending/rate-limited jobs.
insert into public.outbox_jobs(id,workspace_id,job_type,status,priority,scheduled_at,payload)
values
 ('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','message.dispatch','pending',40,now(),jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000002')),
 ('50000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','message.dispatch','running',40,now(),jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000002'));
update public.campaigns set status='paused' where id='00000000-0000-0000-0000-000000000002';
update public.outbox_jobs
set status='pending', finished_at=null, retry_after=null
where id='50000000-0000-0000-0000-000000000002';
DO $$
BEGIN
  IF NOT EXISTS (
    select 1 from public.outbox_jobs
    where id='50000000-0000-0000-0000-000000000001'
      and status='cancelled'
      and last_error='campaign_became_inactive'
  ) THEN RAISE EXCEPTION 'campaign pause did not cancel eligible send'; END IF;
  IF NOT EXISTS (
    select 1 from public.outbox_jobs
    where id='50000000-0000-0000-0000-000000000002'
      and status='cancelled'
      and last_error='campaign_became_inactive'
  ) THEN RAISE EXCEPTION 'paused campaign retry was not cancelled'; END IF;
END $$;

-- The production stale-lease sweep must not abort when it encounters a running
-- campaign send whose campaign became paused. The activation trigger converts
-- the attempted running -> pending release into terminal cancelled.
insert into public.campaigns(id,workspace_id,status) values
 ('00000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','running');
insert into public.outbox_jobs(
  id,workspace_id,job_type,status,priority,scheduled_at,started_at,
  attempt_count,max_attempts,payload
) values (
  '50000000-0000-0000-0000-000000000003',
  '10000000-0000-0000-0000-000000000001',
  'message.dispatch','running',40,now()-interval '20 minutes',
  now()-interval '20 minutes',1,10,
  jsonb_build_object('sendMode','template','campaignId','00000000-0000-0000-0000-000000000003')
);
update public.campaigns
set status='paused'
where id='00000000-0000-0000-0000-000000000003';
select * from public.release_stuck_outbox_jobs(interval '10 minutes');
DO $$
BEGIN
  IF NOT EXISTS (
    select 1 from public.outbox_jobs
    where id='50000000-0000-0000-0000-000000000003'
      and status='cancelled'
      and last_error='campaign_became_inactive'
  ) THEN RAISE EXCEPTION 'stale paused campaign lease was not cancelled'; END IF;
END $$;

select 'REALTIME_GUARD_SQL_OK' verification;
