-- BORD-1085 local harness probes. LOCAL ONLY: the probes really attempt writes (each one runs
-- in a subtransaction that is always rolled back). Never run this against Supabase.
-- Usage: psql -v phase=before|after -f probes.sql
-- Each probe switches to a client role the way PostgREST does (SET ROLE + JWT claims GUC) and
-- records ok / denied. "before" documents the holes (RED), "after" the fix (GREEN).

select set_config('bord1085.phase', :'phase', false) as phase \gset

create temp table probe_results (
  ord int, probe text, as_role text, expected text, outcome text
);

create function pg_temp.probe(p_role text, p_sub uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v_outcome text;
  v_val text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      json_build_object('sub', p_sub, 'role', p_role)::text, true);
    perform set_config('role', p_role, true);
    execute p_sql into v_val;
    v_outcome := 'ok' || coalesce(': ' || v_val, '');
    raise exception using errcode = 'P0001', message = 'bord1085_probe_rollback';
  exception
    when insufficient_privilege then
      v_outcome := 'denied';
    when others then
      if sqlerrm <> 'bord1085_probe_rollback' then
        v_outcome := 'error ' || sqlstate || ': ' || sqlerrm;
      end if;
  end;
  return v_outcome;
end;
$$;

do $probes$
declare
  c_a   constant text := '0000000a-0000-4000-8000-00000000000a';
  c_b   constant text := '0000000b-0000-4000-8000-00000000000b';
  c_ua  constant uuid := '000000aa-0000-4000-8000-0000000000aa';
  v_after boolean := current_setting('bord1085.phase') = 'after';
  r record;
begin
  for r in
    select * from (values
      -- PLT-01: secret RPCs
      (10, 'rpc sb_read_workspace_secret(other workspace)', 'authenticated', c_ua,
           format('select public.sb_read_workspace_secret(%L, %L)', c_b, 'meta-access-token'),
           'ok: synthetic-secret-b', 'denied'),
      (11, 'rpc sb_read_workspace_secret(other workspace)', 'anon', null::uuid,
           format('select public.sb_read_workspace_secret(%L, %L)', c_b, 'meta-access-token'),
           'ok: synthetic-secret-b', 'denied'),
      (12, 'rpc sb_resolve_workspace_by_verify_token', 'authenticated', c_ua,
           format('select public.sb_resolve_workspace_by_verify_token(%L)', 'synthetic-verify-token-b'),
           'ok: ' || c_b, 'denied'),
      (13, 'direct app_private.read_workspace_secret', 'authenticated', c_ua,
           format('select app_private.read_workspace_secret(%L, %L)', c_b, 'meta-access-token'),
           'denied', 'denied'),
      (14, 'rpc sb_read_workspace_secret(other workspace)', 'service_role', null::uuid,
           format('select public.sb_read_workspace_secret(%L, %L)', c_b, 'meta-access-token'),
           'ok: synthetic-secret-b', 'ok: synthetic-secret-b'),
      (15, 'rpc sb_resolve_workspace_by_verify_token', 'service_role', null::uuid,
           format('select public.sb_resolve_workspace_by_verify_token(%L)', 'synthetic-verify-token-b'),
           'ok: ' || c_b, 'ok: ' || c_b),
      -- DB-06: member JWT writes to ops tables (own workspace)
      (20, 'insert outbox_jobs', 'authenticated', c_ua,
           'insert into public.outbox_jobs select * from public.outbox_jobs where false returning 1', 'ok', 'denied'),
      (21, 'update outbox_jobs', 'authenticated', c_ua,
           'update public.outbox_jobs set status = status where false returning 1', 'ok', 'denied'),
      (22, 'delete outbox_jobs', 'authenticated', c_ua,
           'delete from public.outbox_jobs where false returning 1', 'ok', 'denied'),
      (23, 'insert webhook_events', 'authenticated', c_ua,
           'insert into public.webhook_events select * from public.webhook_events where false returning 1', 'ok', 'denied'),
      (24, 'update webhook_events', 'authenticated', c_ua,
           'update public.webhook_events set processing_status = processing_status where false returning 1', 'ok', 'denied'),
      (25, 'delete webhook_events', 'authenticated', c_ua,
           'delete from public.webhook_events where false returning 1', 'ok', 'denied'),
      (26, 'insert messages', 'authenticated', c_ua,
           'insert into public.messages select * from public.messages where false returning 1', 'ok', 'denied'),
      (27, 'update messages', 'authenticated', c_ua,
           'update public.messages set body = body where false returning 1', 'ok', 'denied'),
      (28, 'delete messages', 'authenticated', c_ua,
           'delete from public.messages where false returning 1', 'ok', 'denied'),
      (29, 'insert outbox_jobs', 'anon', null::uuid,
           'insert into public.outbox_jobs select * from public.outbox_jobs where false returning 1', 'ok', 'denied'),
      (30, 'update responder_runs', 'authenticated', c_ua,
           'update public.responder_runs set updated_at = updated_at where false returning 1', 'ok', 'denied'),
      (31, 'delete consent_events', 'authenticated', c_ua,
           'delete from public.consent_events where false returning 1', 'ok', 'denied'),
      (32, 'insert usage_stats', 'authenticated', c_ua,
           'insert into public.usage_stats select * from public.usage_stats where false returning 1', 'ok', 'denied'),
      (33, 'insert audit_logs', 'anon', null::uuid,
           'insert into public.audit_logs select * from public.audit_logs where false returning 1', 'ok', 'denied'),
      -- reads
      (40, 'select outbox_jobs', 'authenticated', c_ua,
           'select count(*) from public.outbox_jobs', 'ok: 0', 'denied'),
      (41, 'select webhook_events', 'authenticated', c_ua,
           'select count(*) from public.webhook_events', 'ok: 0', 'denied'),
      (42, 'select messages (kept, RLS-scoped)', 'authenticated', c_ua,
           'select count(*) from public.messages', 'ok: 0', 'ok: 0'),
      (43, 'select audit_logs of other workspace', 'authenticated', c_ua,
           'select count(*) from public.audit_logs', 'ok: 1', 'ok: 0'),
      (44, 'select audit_logs of other workspace', 'anon', null::uuid,
           'select count(*) from public.audit_logs', 'ok: 1', 'denied'),
      (45, 'select messages', 'anon', null::uuid,
           'select count(*) from public.messages', 'ok: 0', 'denied'),
      -- service_role keeps everything
      (50, 'insert outbox_jobs', 'service_role', null::uuid,
           'insert into public.outbox_jobs select * from public.outbox_jobs where false returning 1', 'ok', 'ok'),
      (51, 'update webhook_events', 'service_role', null::uuid,
           'update public.webhook_events set processing_status = processing_status where false returning 1', 'ok', 'ok'),
      (52, 'delete messages', 'service_role', null::uuid,
           'delete from public.messages where false returning 1', 'ok', 'ok'),
      (53, 'select audit_logs', 'service_role', null::uuid,
           'select count(*) from public.audit_logs', 'ok: 1', 'ok: 1'),
      (54, 'insert audit_logs', 'service_role', null::uuid,
           'insert into public.audit_logs select * from public.audit_logs where false returning 1', 'ok', 'ok'),
      -- DB-06 through SECURITY DEFINER RPCs (review B2); fixture: one pending and one stale
      -- running outbox job in workspace B
      (16, 'control: rpc claim_next_realtime_outbox_job (revoked by its own migration)', 'anon', null::uuid,
           'select count(*)::text from public.claim_next_realtime_outbox_job()', 'denied', 'denied'),
      (17, 'control: rpc accept_message_draft_for_dispatch', 'authenticated', c_ua,
           'select public.accept_message_draft_for_dispatch(null, null, null, null, null, null)::text',
           'denied', 'denied'),
      (18, 'control: rpc apply_consent_override', 'anon', null::uuid,
           'select public.apply_consent_override(null, null, null, null, null, null)::text', 'denied', 'denied'),
      (34, 'rpc claim_next_outbox_job (claims any workspace''s job)', 'anon', null::uuid,
           'select min(workspace_id::text) from public.claim_next_outbox_job()', 'ok: ' || c_b, 'denied'),
      (35, 'rpc claim_next_outbox_job (member of A claims B''s job)', 'authenticated', c_ua,
           'select min(workspace_id::text) from public.claim_next_outbox_job()', 'ok: ' || c_b, 'denied'),
      (36, 'rpc release_stuck_outbox_jobs(0 s)', 'anon', null::uuid,
           'select (released_count + failed_count)::text from public.release_stuck_outbox_jobs(interval ''0 seconds'')',
           'ok: 1', 'denied'),
      (37, 'rpc release_stuck_outbox_jobs(0 s)', 'authenticated', c_ua,
           'select (released_count + failed_count)::text from public.release_stuck_outbox_jobs(interval ''0 seconds'')',
           'ok: 1', 'denied'),
      (38, 'rpc increment_usage_stat(other workspace)', 'anon', null::uuid,
           format('select ''called'' from (select public.increment_usage_stat(%L, current_date, %L, 1)) s', c_b, 'bord1085-probe'),
           'ok: called', 'denied'),
      (39, 'rpc increment_usage_stat(other workspace)', 'authenticated', c_ua,
           format('select ''called'' from (select public.increment_usage_stat(%L, current_date, %L, 1)) s', c_b, 'bord1085-probe'),
           'ok: called', 'denied'),
      (55, 'rpc claim_next_outbox_job', 'service_role', null::uuid,
           'select min(workspace_id::text) from public.claim_next_outbox_job()', 'ok: ' || c_b, 'ok: ' || c_b),
      (56, 'rpc release_stuck_outbox_jobs(0 s)', 'service_role', null::uuid,
           'select (released_count + failed_count)::text from public.release_stuck_outbox_jobs(interval ''0 seconds'')',
           'ok: 1', 'ok: 1'),
      (57, 'rpc increment_usage_stat', 'service_role', null::uuid,
           format('select ''called'' from (select public.increment_usage_stat(%L, current_date, %L, 1)) s', c_b, 'bord1085-probe'),
           'ok: called', 'ok: called'),
      (58, 'rpc claim_next_realtime_outbox_job', 'service_role', null::uuid,
           'select ''called'' from (select count(*) from public.claim_next_realtime_outbox_job()) s',
           'ok: called', 'ok: called'),
      (59, 'insert outbox_jobs row (fires the row triggers)', 'service_role', null::uuid,
           format('insert into public.outbox_jobs (workspace_id, job_type, status, payload) values (%L, %L, %L, %L) returning %L',
                  c_a, 'message.dispatch', 'pending', '{"synthetic": true}', 'inserted'),
           'ok: inserted', 'ok: inserted')
    ) as v (ord, probe, as_role, sub, sql, expect_before, expect_after)
  loop
    insert into probe_results
    values (r.ord, r.probe, r.as_role,
            case when v_after then r.expect_after else r.expect_before end,
            pg_temp.probe(r.as_role, r.sub, r.sql));
  end loop;
end;
$probes$;

select ord, probe, as_role, expected, outcome,
       case when outcome = expected then 'PASS' else 'FAIL' end as status
  from probe_results
 order by ord;

select :'phase' as phase,
       count(*) filter (where outcome <> expected) as failures,
       count(*) as probes
  from probe_results;
