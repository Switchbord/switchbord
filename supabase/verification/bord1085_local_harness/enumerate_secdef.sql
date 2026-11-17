-- BORD-1085 local harness: every SECURITY DEFINER function in schema public whose body writes
-- one of the ops/queue/log tables (directly, or by calling another such function), with its
-- current client EXECUTE. These are the DB-06 bypasses through PostgREST /rpc (review B2).
-- Trigger functions cannot be called through /rpc, but they are listed for completeness.
-- Read-only. LOCAL ONLY.
with recursive
ops (t) as (
  values ('outbox_jobs'), ('webhook_events'), ('messages'), ('responder_runs'),
         ('audit_logs'), ('consent_events'), ('usage_stats')
),
definer as (
  select p.oid, p.proname, p.prosrc, p.prorettype = 'trigger'::regtype as is_trigger
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef
),
direct as (
  select d.oid, ops.t
    from definer d
    join ops on d.prosrc ~* ('(insert\s+into|update|delete\s+from|merge\s+into|truncate(\s+table)?)\s+(only\s+)?(public\.)?"?'
                             || ops.t || '"?\M')
),
writers (oid, via) as (
  select distinct oid, 'direct'::text from direct
  union
  select d.oid, ('calls ' || w.proname::text) collate "default"
    from definer d
    join writers wr on true
    join pg_proc w on w.oid = wr.oid
   where d.oid <> w.oid and d.prosrc ~* ('\m' || w.proname || '\s*\(')
)
select p.oid::regprocedure::text as function,
       d.is_trigger,
       coalesce((select string_agg(t, ',' order by t) from direct x where x.oid = p.oid), '') as writes,
       (select string_agg(distinct via, ',') from writers w2 where w2.oid = p.oid) as via,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_exec
  from pg_proc p
  join definer d on d.oid = p.oid
 where p.oid in (select oid from writers)
 order by d.is_trigger, 1;
