-- BORD-1089 assertions for 20261116120000/20261116120001 (run via
-- run-outbox-fenced-leases.sh against a throwaway database only).
\set ON_ERROR_STOP on

create or replace function pg_temp.check(cond boolean, msg text)
returns void
language plpgsql
as $$
begin
  if cond is not true then
    raise exception 'ASSERTION FAILED: %', msg;
  end if;
end;
$$;

-- 0. Columns are additive: nullable, no default.
do $$
declare
  n integer;
begin
  select count(*) into n
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'outbox_jobs'
    and column_name in ('lease_token', 'lease_expires_at', 'retry_deadline_at')
    and is_nullable = 'YES'
    and column_default is null;
  perform pg_temp.check(n = 3, 'lease columns are nullable without default');
end $$;

-- 1. Fencing: after worker B re-claims an expired lease, worker A's
--    complete / fail / heartbeat update 0 rows.
do $$
declare
  ws uuid := gen_random_uuid();
  j uuid;
  a public.outbox_jobs;
  b public.outbox_jobs;
  n integer;
  hb timestamptz;
begin
  insert into public.workspaces (id) values (ws);
  insert into public.outbox_jobs (workspace_id, job_type) values (ws, 'template.sync') returning id into j;

  select * into a from public.claim_next_outbox_job_leased(ws, null, null, 60);
  perform pg_temp.check(a.id = j, 'A claims the job');
  perform pg_temp.check(a.status = 'running' and a.attempt_count = 1, 'A claim marks running, attempt 1');
  perform pg_temp.check(a.lease_token is not null and a.lease_expires_at > a.started_at, 'A claim sets a lease');

  -- now() is fixed inside this transaction: age the run instead of waiting.
  update public.outbox_jobs
  set started_at = now() - interval '2 minutes', lease_expires_at = now() - interval '1 second'
  where id = j;
  select released_count into n from public.release_expired_outbox_leases();
  perform pg_temp.check(n = 1, 'sweep releases the expired lease');
  perform pg_temp.check((select status from public.outbox_jobs where id = j) = 'pending', 'released row is pending');
  perform pg_temp.check((select lease_token from public.outbox_jobs where id = j) is null, 'released row has no lease');

  select * into b from public.claim_next_outbox_job_leased(ws, null, null, 60);
  perform pg_temp.check(b.id = j and b.lease_token <> a.lease_token, 'B re-claims with a new token');
  perform pg_temp.check(b.attempt_count = 2, 'the lost run counts as an attempt');

  select count(*) into n from public.complete_outbox_job_leased(j, a.lease_token);
  perform pg_temp.check(n = 0, 'A complete updates 0 rows');
  select count(*) into n from public.fail_outbox_job_leased(j, a.lease_token, 'retry', 'late failure', now(), null);
  perform pg_temp.check(n = 0, 'A fail updates 0 rows');
  select count(*) into n from public.fail_outbox_job_leased(j, a.lease_token, 'dead_letter', 'late failure');
  perform pg_temp.check(n = 0, 'A dead-letter updates 0 rows');
  hb := public.heartbeat_outbox_job_lease(j, a.lease_token, 60);
  perform pg_temp.check(hb is null, 'A heartbeat fails closed');
  select count(*) into n from public.complete_outbox_job_leased(j, null);
  perform pg_temp.check(n = 0, 'a null token never matches');

  select count(*) into n from public.complete_outbox_job_leased(j, b.lease_token);
  perform pg_temp.check(n = 1, 'B complete succeeds');
  perform pg_temp.check(
    (select status = 'completed' and lease_token is null and lease_expires_at is null and finished_at is not null
     from public.outbox_jobs where id = j),
    'completed row has its lease cleared'
  );
  select count(*) into n from public.complete_outbox_job_leased(j, b.lease_token);
  perform pg_temp.check(n = 0, 'a second complete is a no-op');
end $$;

-- 2. Heartbeat extends the lease; a heartbeat-extended lease outlives the
--    legacy 10-minute rule and is NOT released while it is fresh (WRK-05).
do $$
declare
  ws uuid := gen_random_uuid();
  a public.outbox_jobs;
  hb timestamptz;
  n integer;
begin
  insert into public.workspaces (id) values (ws);
  insert into public.outbox_jobs (workspace_id, job_type) values (ws, 'agent.run');
  select * into a from public.claim_next_outbox_job_leased(ws, null, null, 30);

  update public.outbox_jobs set lease_expires_at = now() + interval '1 second' where id = a.id;
  hb := public.heartbeat_outbox_job_lease(a.id, a.lease_token, 300);
  perform pg_temp.check(hb > now() + interval '200 seconds', 'heartbeat extends the lease');
  perform pg_temp.check((select lease_expires_at from public.outbox_jobs where id = a.id) = hb, 'heartbeat persists the expiry');

  update public.outbox_jobs set started_at = now() - interval '20 minutes' where id = a.id;
  select released_count + dead_lettered_count into n from public.release_expired_outbox_leases();
  perform pg_temp.check(n = 0, 'a fresh lease is not swept even after 20 minutes of runtime');
  perform pg_temp.check((select status from public.outbox_jobs where id = a.id) = 'running', 'long job stays running');
end $$;

-- 3. Rate limits refund the attempt: 20 rate-limited re-claims never exhaust
--    max_attempts; the first retry deadline is kept.
do $$
declare
  ws uuid := gen_random_uuid();
  j uuid;
  a public.outbox_jobs;
  r public.outbox_jobs;
  first_deadline timestamptz := date_trunc('second', now()) + interval '1 day';
begin
  insert into public.workspaces (id) values (ws);
  insert into public.outbox_jobs (workspace_id, job_type, max_attempts) values (ws, 'message.dispatch', 3) returning id into j;

  for i in 1..20 loop
    select * into a from public.claim_next_outbox_job_leased(ws, null, null, 60);
    perform pg_temp.check(a.id = j, format('rate-limited job is claimable again (round %s)', i));
    select * into r from public.fail_outbox_job_leased(
      j, a.lease_token, 'rate_limited', 'Meta rate limit (131056)',
      now() - interval '1 second',
      first_deadline + make_interval(hours => i)
    );
    perform pg_temp.check(r.status = 'rate_limited', 'status rate_limited');
    perform pg_temp.check(r.attempt_count = 0, format('attempt refunded (round %s, got %s)', i, r.attempt_count));
    perform pg_temp.check(r.attempts = i, 'rate-limit counter incremented');
    perform pg_temp.check(r.lease_token is null, 'lease cleared');
  end loop;
  perform pg_temp.check(
    (select retry_deadline_at from public.outbox_jobs where id = j) = first_deadline + interval '1 hour',
    'retry deadline keeps its first value'
  );
  perform pg_temp.check(
    (select last_error from public.outbox_jobs where id = j) = 'Meta rate limit (131056)',
    'rate limit records the last error'
  );
end $$;

-- 4. Retry then dead-letter: last error recorded, terminal, never re-claimed.
do $$
declare
  ws uuid := gen_random_uuid();
  j uuid;
  a public.outbox_jobs;
  r public.outbox_jobs;
  n integer;
begin
  insert into public.workspaces (id) values (ws);
  insert into public.outbox_jobs (workspace_id, job_type) values (ws, 'campaign.dispatch') returning id into j;

  select * into a from public.claim_next_outbox_job_leased(ws, null, null, 60);
  select * into r from public.fail_outbox_job_leased(j, a.lease_token, 'retry', 'boom 1', now() - interval '1 second', now() + interval '1 hour');
  perform pg_temp.check(r.status = 'pending' and r.finished_at is null, 'retry re-queues as pending');
  perform pg_temp.check(r.attempt_count = 1 and r.last_error = 'boom 1', 'retry keeps the attempt and the error');
  perform pg_temp.check(r.lease_token is null and r.retry_deadline_at is not null, 'retry clears the lease, sets a deadline');

  select * into a from public.claim_next_outbox_job_leased(ws, null, null, 60);
  perform pg_temp.check(a.id = j and a.attempt_count = 2, 'retried job claimed again');
  select * into r from public.fail_outbox_job_leased(j, a.lease_token, 'dead_letter', repeat('x', 5000));
  perform pg_temp.check(r.status = 'dead_letter' and r.finished_at is not null, 'dead-letter is terminal');
  perform pg_temp.check(length(r.last_error) = 4000, 'last error is capped');

  select count(*) into n from public.claim_next_outbox_job_leased(ws, null, null, 60);
  perform pg_temp.check(n = 0, 'leased picker never claims dead_letter');
  select count(*) into n from public.claim_next_outbox_job(ws);
  perform pg_temp.check(n = 0, 'legacy picker never claims dead_letter');
end $$;

-- 5. Sweep dead-letters exhausted expired leases.
do $$
declare
  ws uuid := gen_random_uuid();
  a public.outbox_jobs;
  n integer;
begin
  insert into public.workspaces (id) values (ws);
  insert into public.outbox_jobs (workspace_id, job_type, max_attempts) values (ws, 'template.sync', 1);
  select * into a from public.claim_next_outbox_job_leased(ws, null, null, 60);
  update public.outbox_jobs
  set started_at = now() - interval '2 minutes', lease_expires_at = now() - interval '1 second'
  where id = a.id;
  select dead_lettered_count into n from public.release_expired_outbox_leases();
  perform pg_temp.check(n = 1, 'exhausted expired lease is dead-lettered');
  perform pg_temp.check(
    (select status = 'dead_letter' and last_error like 'lease expired%' from public.outbox_jobs where id = a.id),
    'dead-letter records the lease-expiry reason'
  );
end $$;

-- 6. Rows claimed by the legacy picker keep the legacy 10-minute rule, even
--    with a stale lease from an earlier leased run.
do $$
declare
  ws uuid := gen_random_uuid();
  old_job uuid;
  young_job uuid;
  stale_job uuid;
  a public.outbox_jobs;
  n integer;
begin
  insert into public.workspaces (id) values (ws);
  insert into public.outbox_jobs (workspace_id, job_type, priority) values (ws, 'template.sync', 1) returning id into old_job;
  perform * from public.claim_next_outbox_job(ws);
  update public.outbox_jobs set started_at = now() - interval '11 minutes' where id = old_job;

  insert into public.outbox_jobs (workspace_id, job_type, priority) values (ws, 'template.sync', 2) returning id into young_job;
  perform * from public.claim_next_outbox_job(ws);
  update public.outbox_jobs set started_at = now() - interval '5 minutes' where id = young_job;

  insert into public.outbox_jobs (workspace_id, job_type, priority) values (ws, 'template.sync', 3) returning id into stale_job;
  select * into a from public.claim_next_outbox_job_leased(ws, null, null, 60);
  perform pg_temp.check(a.id = stale_job, 'stale job leased');
  -- legacy code moves it back to pending without clearing the lease ...
  update public.outbox_jobs
  set status = 'pending', started_at = null, lease_expires_at = now() - interval '30 minutes'
  where id = stale_job;
  -- ... and the legacy picker claims it again
  perform * from public.claim_next_outbox_job(ws);
  perform pg_temp.check((select status from public.outbox_jobs where id = stale_job) = 'running', 'legacy re-claim');

  select released_count into n from public.release_expired_outbox_leases();
  perform pg_temp.check(n = 1, format('only the 11-minute legacy row is released (got %s)', n));
  perform pg_temp.check((select status from public.outbox_jobs where id = old_job) = 'pending', 'old legacy row released');
  perform pg_temp.check((select status from public.outbox_jobs where id = young_job) = 'running', 'young legacy row kept');
  perform pg_temp.check((select status from public.outbox_jobs where id = stale_job) = 'running', 'stale lease ignored for a legacy run');

  -- the legacy sweep and fail path still work after the migration
  perform * from public.release_stuck_outbox_jobs(interval '10 minutes');
  update public.outbox_jobs set status = 'completed' where workspace_id = ws and status = 'running';
end $$;

-- 7. Realtime leased picker keeps the realtime predicate.
do $$
declare
  ws uuid := gen_random_uuid();
  inbound uuid;
  a public.outbox_jobs;
  n integer;
begin
  insert into public.workspaces (id) values (ws);
  insert into public.outbox_jobs (workspace_id, job_type, priority, payload)
  values (ws, 'process_webhook_event', 10, '{"topic":"statuses"}');
  insert into public.outbox_jobs (workspace_id, job_type, priority, payload)
  values (ws, 'process_webhook_event', 10, '{"topic":"messages"}')
  returning id into inbound;

  select * into a from public.claim_next_realtime_outbox_job_leased(ws, 60);
  perform pg_temp.check(a.id = inbound and a.lease_token is not null, 'realtime picker claims inbound with a lease');
  select count(*) into n from public.claim_next_realtime_outbox_job_leased(ws, 60);
  perform pg_temp.check(n = 0, 'realtime picker skips status receipts');
  select count(*) into n from public.claim_next_outbox_job_leased(ws, null, array['agent.run'], 60);
  perform pg_temp.check(n = 0, 'include filter is honoured');
  select count(*) into n from public.claim_next_outbox_job_leased(ws, array['process_webhook_event'], null, 60);
  perform pg_temp.check(n = 0, 'exclude filter is honoured');
end $$;

-- 8. Campaign guard trigger still applies to leased transitions: a retry of a
--    send whose campaign was paused while it ran becomes cancelled.
do $$
declare
  ws uuid := gen_random_uuid();
  c uuid;
  a public.outbox_jobs;
  r public.outbox_jobs;
begin
  insert into public.workspaces (id) values (ws);
  insert into public.campaigns (workspace_id, status) values (ws, 'running') returning id into c;
  insert into public.outbox_jobs (workspace_id, job_type, priority, payload)
  values (ws, 'message.dispatch', 40, jsonb_build_object('sendMode', 'template', 'campaignId', c::text));
  select * into a from public.claim_next_outbox_job_leased(ws, null, null, 60);
  update public.campaigns set status = 'paused' where id = c;
  select * into r from public.fail_outbox_job_leased(a.id, a.lease_token, 'retry', 'boom', now(), null);
  perform pg_temp.check(r.status = 'cancelled' and r.last_error = 'campaign_became_inactive', 'guard trigger cancels the retry');
end $$;

-- 9. Invalid input and grants.
do $$
begin
  begin
    perform * from public.fail_outbox_job_leased(gen_random_uuid(), gen_random_uuid(), 'bogus', 'x');
    raise exception 'ASSERTION FAILED: invalid outcome accepted';
  exception when invalid_parameter_value then
    null;
  end;
  begin
    perform * from public.fail_outbox_job_leased(gen_random_uuid(), gen_random_uuid(), 'retry', 'x', null);
    raise exception 'ASSERTION FAILED: retry without p_retry_at accepted';
  exception when invalid_parameter_value then
    null;
  end;

  perform pg_temp.check(
    not has_function_privilege('anon', 'public.complete_outbox_job_leased(uuid, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.fail_outbox_job_leased(uuid, uuid, text, text, timestamptz, timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.claim_next_outbox_job_leased(uuid, text[], text[], integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.release_expired_outbox_leases(interval)', 'execute'),
    'anon/authenticated cannot execute lease functions'
  );
  perform pg_temp.check(
    has_function_privilege('service_role', 'public.heartbeat_outbox_job_lease(uuid, uuid, integer)', 'execute')
    and has_function_privilege('service_role', 'public.claim_next_realtime_outbox_job_leased(uuid, integer)', 'execute'),
    'service_role can execute lease functions'
  );

  -- B1: the legacy queue functions are closed to the browser roles too.
  perform pg_temp.check(
    not has_function_privilege('anon', 'public.claim_next_outbox_job(uuid, text[], text[])', 'execute')
    and not has_function_privilege('authenticated', 'public.claim_next_outbox_job(uuid, text[], text[])', 'execute')
    and not has_function_privilege('anon', 'public.claim_next_realtime_outbox_job(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.claim_next_realtime_outbox_job(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.release_stuck_outbox_jobs(interval)', 'execute')
    and not has_function_privilege('authenticated', 'public.release_stuck_outbox_jobs(interval)', 'execute'),
    'anon/authenticated cannot execute the legacy queue functions'
  );
  perform pg_temp.check(
    has_function_privilege('service_role', 'public.claim_next_outbox_job(uuid, text[], text[])', 'execute')
    and has_function_privilege('service_role', 'public.claim_next_realtime_outbox_job(uuid)', 'execute')
    and has_function_privilege('service_role', 'public.release_stuck_outbox_jobs(interval)', 'execute'),
    'service_role keeps the legacy queue functions'
  );

  -- All twelve role/function pairs for the new functions.
  perform pg_temp.check(
    not has_function_privilege('anon', 'public.claim_next_realtime_outbox_job_leased(uuid, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.claim_next_realtime_outbox_job_leased(uuid, integer)', 'execute')
    and not has_function_privilege('anon', 'public.heartbeat_outbox_job_lease(uuid, uuid, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.heartbeat_outbox_job_lease(uuid, uuid, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.complete_outbox_job_leased(uuid, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.fail_outbox_job_leased(uuid, uuid, text, text, timestamptz, timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.claim_next_outbox_job_leased(uuid, text[], text[], integer)', 'execute')
    and not has_function_privilege('anon', 'public.release_expired_outbox_leases(interval)', 'execute'),
    'anon/authenticated cannot execute any new lease function'
  );
end $$;

select 'all outbox fenced-lease assertions passed' as result;
