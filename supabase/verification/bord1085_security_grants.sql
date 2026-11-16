-- BORD-1085 post-apply verification (PLT-01, DB-06).
--
-- READ-ONLY and production-safe: catalog and privilege lookups only, inside a READ ONLY
-- transaction that is rolled back. It reads no business rows, executes none of the
-- functions it checks and decrypts nothing.
--
-- Run as postgres, after applying
-- supabase/migrations/20261116213000_bord1085_secret_rpc_and_ops_table_grants.sql:
--   psql -X -v ON_ERROR_STOP=1 "<connection>" -f supabase/verification/bord1085_security_grants.sql
-- or paste it into the Supabase SQL editor.
--
-- Output: one row per check with status PASS, FAIL or INFO. INFO rows report state
-- without judging it (owners, ACLs, SECURITY DEFINER, search_path, kept SELECTs). The last
-- row is the summary. Pass criterion: zero FAIL rows. Works on PostgreSQL 15-17.

begin transaction read only;
set local statement_timeout = '15s';
set local search_path = pg_catalog;

with
roles as (
  select r.rolname::text as role_name, r.oid as role_oid
    from pg_roles r
   where r.rolname in ('anon', 'authenticated', 'service_role')
),
client_roles as (
  select * from roles where role_name in ('anon', 'authenticated')
),
fn_spec (nsp, fn, args, is_wrapper, inner_fn) as (
  values
    ('public',      'sb_read_workspace_secret',             'uuid, text', true,  'read_workspace_secret'),
    ('public',      'sb_resolve_workspace_by_verify_token', 'text',       true,  'resolve_workspace_by_verify_token'),
    ('app_private', 'read_workspace_secret',                'uuid, text', false, null),
    ('app_private', 'resolve_workspace_by_verify_token',    'text',       false, null)
),
fns as (
  -- every overload of each name (review N3); s.args is only shown when the name is missing
  select s.*, format('%s.%s(%s)', s.nsp, s.fn, coalesce(oidvectortypes(p.proargtypes), s.args)) as obj,
         p.oid, p.proowner, p.prosecdef, p.proconfig, p.proacl
    from fn_spec s
    left join pg_namespace n on n.nspname = s.nsp
    left join pg_proc p
      on p.pronamespace = n.oid
     and p.proname = s.fn
),
writer_names (fn) as (
  -- public SECURITY DEFINER functions whose bodies write an ops table (migration section 1b)
  values ('claim_next_outbox_job'), ('claim_next_realtime_outbox_job'), ('release_stuck_outbox_jobs'),
         ('increment_usage_stat'), ('accept_message_draft_for_dispatch'), ('apply_consent_override'),
         ('cancel_inactive_campaign_dispatches'), ('sync_responder_run_outbox_from_job'),
         ('sync_responder_run_review_from_draft')
),
writers as (
  select w.fn, p.oid, p.proowner, p.proacl,
         format('public.%s(%s)', w.fn, coalesce(oidvectortypes(p.proargtypes), '...')) as obj
    from writer_names w
    left join pg_proc p on p.pronamespace = 'public'::regnamespace and p.proname = w.fn
),
ops_tables (t) as (
  values ('outbox_jobs'), ('webhook_events'), ('messages'), ('responder_runs'),
         ('audit_logs'), ('consent_events'), ('usage_stats')
),
writer_scan as (
  -- dynamic safety net: ANY callable SECURITY DEFINER function in public whose body writes an
  -- ops table and is still executable by PUBLIC, anon or authenticated
  select distinct p.oid, p.oid::regprocedure::text as obj
    from pg_proc p
    join ops_tables o
      on p.prosrc ~* ('(insert\s+into|update|delete\s+from|merge\s+into|truncate(\s+table)?)\s+(only\s+)?(public\.)?"?'
                      || o.t || '"?\M')
   where p.pronamespace = 'public'::regnamespace
     and p.prosecdef
     and p.prorettype <> 'trigger'::regtype
     and (exists (select 1 from client_roles c where has_function_privilege(c.role_oid, p.oid, 'EXECUTE'))
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
),
tbl_spec (tbl, authenticated_select) as (
  values
    ('outbox_jobs',    'revoked'),
    ('webhook_events', 'revoked'),
    ('responder_runs', 'revoked'),
    ('messages',       'kept'),
    ('audit_logs',     'kept'),
    ('consent_events', 'kept'),
    ('usage_stats',    'kept')
),
tbls as (
  select s.*, 'public.' || s.tbl as obj, c.oid, c.relacl, c.relrowsecurity
    from tbl_spec s
    left join pg_class c
      on c.relname = s.tbl
     and c.relnamespace = 'public'::regnamespace
     and c.relkind in ('r', 'p')
),
checks (ord, check_name, object, role_name, expected, actual) as (
  -- 1. roles
  select 10, 'role exists', r.rn, r.rn, 'true',
         (exists (select 1 from pg_roles where rolname = r.rn))::text
    from (values ('anon'), ('authenticated'), ('service_role')) as r (rn)
  union all
  select 11, 'client role is superuser, BYPASSRLS or member of service_role', c.role_name, c.role_name,
         'false',
         (r.rolsuper or r.rolbypassrls
           or coalesce(pg_has_role(c.role_oid, (select role_oid from roles where role_name = 'service_role'), 'MEMBER'), false))::text
    from client_roles c
    join pg_roles r on r.oid = c.role_oid

  -- 2. secret-reading functions
  union all
  select 20, 'function exists', f.obj, null,
         case when f.is_wrapper then 'true' else '(report: prod-only, not in migrations)' end,
         (f.oid is not null)::text
    from fns f
  union all
  select 21, 'PUBLIC has EXECUTE', f.obj, 'public', 'false',
         exists (
           select 1 from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
            where a.grantee = 0 and a.privilege_type = 'EXECUTE'
         )::text
    from fns f where f.oid is not null
  union all
  select 22, 'EXECUTE', f.obj, c.role_name, 'false',
         has_function_privilege(c.role_oid, f.oid, 'EXECUTE')::text
    from fns f cross join client_roles c where f.oid is not null
  union all
  select 23, 'EXECUTE', f.obj, 'service_role',
         case when f.is_wrapper then 'true' else '(report)' end,
         has_function_privilege(r.role_oid, f.oid, 'EXECUTE')::text
    from fns f join roles r on r.role_name = 'service_role' where f.oid is not null
  union all
  select 24, 'wrapper owner can EXECUTE inner function', i.obj, pg_get_userbyid(w.proowner), 'true',
         has_function_privilege(w.proowner, i.oid, 'EXECUTE')::text
    from fns w join fns i on i.nsp = 'app_private' and i.fn = w.inner_fn
   where w.is_wrapper and w.oid is not null and i.oid is not null
  union all
  select 25, 'search_path pinned', f.obj, null,
         case when f.is_wrapper then 'true' else '(report)' end,
         exists (select 1 from unnest(coalesce(f.proconfig, '{}')) cfg where cfg like 'search_path=%')::text
    from fns f where f.oid is not null
  union all
  select 26, 'proconfig', f.obj, null, '(report)', coalesce(array_to_string(f.proconfig, '; '), '(none)')
    from fns f where f.oid is not null
  union all
  select 27, 'SECURITY DEFINER', f.obj, null, '(report)', f.prosecdef::text
    from fns f where f.oid is not null
  union all
  select 28, 'owner', f.obj, null, '(report)', pg_get_userbyid(f.proowner)::text
    from fns f where f.oid is not null
  union all
  select 29, 'ACL', f.obj, null, '(report)', coalesce(f.proacl::text, '(default: PUBLIC EXECUTE)')
    from fns f where f.oid is not null

  -- 3. schemas and Vault objects behind the functions
  union all
  select 30, 'schema USAGE', n.nspname::text, c.role_name, 'false',
         has_schema_privilege(c.role_oid, n.oid, 'USAGE')::text
    from pg_namespace n cross join client_roles c
   where n.nspname in ('app_private', 'vault')
  union all
  select 31, 'schema CREATE (definer search_path includes public)', 'public', c.role_name, 'false',
         has_schema_privilege(c.role_oid, 'public'::regnamespace, 'CREATE')::text
    from client_roles c
  union all
  select 32, 'SELECT', n.nspname || '.' || cl.relname, c.role_name, 'false',
         has_table_privilege(c.role_oid, cl.oid, 'SELECT')::text
    from pg_class cl
    join pg_namespace n on n.oid = cl.relnamespace
    cross join client_roles c
   where n.nspname = 'vault' and cl.relname in ('secrets', 'decrypted_secrets')
  union all
  select 33, 'SELECT', 'app_private.workspace_secret_bindings', c.role_name, 'false',
         has_table_privilege(c.role_oid, cl.oid, 'SELECT')::text
    from pg_class cl
    join pg_namespace n on n.oid = cl.relnamespace
    cross join client_roles c
   where n.nspname = 'app_private' and cl.relname = 'workspace_secret_bindings'

  -- 4. ops/queue/log tables
  union all
  select 40, 'table exists', t.obj, null, 'true', (t.oid is not null)::text
    from tbls t
  union all
  select 41, priv.p, t.obj, c.role_name,
         case
           when priv.p = 'SELECT' and c.role_name = 'authenticated' and t.authenticated_select = 'kept'
             then '(report: kept, RLS-scoped)'
           else 'false'
         end,
         has_table_privilege(c.role_oid, t.oid, priv.p)::text
    from tbls t
    cross join client_roles c
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                       ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as priv (p)
   where t.oid is not null
  union all
  select 42, 'column-level ' || priv.p, t.obj, c.role_name,
         case
           when priv.p = 'SELECT' and c.role_name = 'authenticated' and t.authenticated_select = 'kept'
             then '(report: kept, RLS-scoped)'
           else 'false'
         end,
         has_any_column_privilege(c.role_oid, t.oid, priv.p)::text
    from tbls t
    cross join client_roles c
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) as priv (p)
   where t.oid is not null
  union all
  select 43, 'direct MAINTAIN grant (PG17+)', t.obj, g.grantee_name, 'false',
         exists (
           select 1 from aclexplode(t.relacl) a
            where a.privilege_type = 'MAINTAIN'
              and a.grantee = case when g.grantee_name = 'public' then 0::oid
                                   else (select role_oid from roles where role_name = g.grantee_name) end
         )::text
    from tbls t
    cross join (values ('public'), ('anon'), ('authenticated')) as g (grantee_name)
   where t.oid is not null and t.relacl is not null
  union all
  select 44, priv.p, t.obj, 'service_role', 'true',
         has_table_privilege(r.role_oid, t.oid, priv.p)::text
    from tbls t
    join roles r on r.role_name = 'service_role'
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) as priv (p)
   where t.oid is not null
  union all
  select 45, 'information_schema.role_table_grants write rows (anon/authenticated)', t.obj, null, '0',
         (select count(*) from information_schema.role_table_grants g
           where g.table_schema = 'public' and g.table_name = t.tbl
             and g.grantee in ('anon', 'authenticated', 'PUBLIC')
             and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'))::text
    from tbls t where t.oid is not null
  union all
  select 46, 'row level security enabled', t.obj, null, '(report)', t.relrowsecurity::text
    from tbls t where t.oid is not null

  -- 5. policies that once applied FOR ALL USING (true) to PUBLIC
  union all
  select 50, 'policy roles', s.tbl || ': ' || s.policy_name, null, '{service_role}',
         coalesce((select array_agg(case when r.oid = 0 then 'public' else pg_get_userbyid(r.oid)::text end
                                    order by 1)::text
                     from pg_policy p
                     join pg_class c on c.oid = p.polrelid and c.relnamespace = 'public'::regnamespace
                     cross join unnest(p.polroles) as r (oid)
                    where c.relname = s.tbl and p.polname = s.policy_name),
                  '(absent)')
    from (values
      ('audit_logs',     'Service role can insert audit logs'),
      ('audit_logs',     'Service role can manage audit logs'),
      ('consent_events', 'Service role can manage consent events'),
      ('usage_stats',    'Service role can manage usage stats')
    ) as s (tbl, policy_name)

  -- 6. migration ledger
  union all
  select 60, 'migration recorded in supabase_migrations.schema_migrations', '20261116213000', null, '1',
         case
           when to_regclass('supabase_migrations.schema_migrations') is null then '(no ledger table)'
           else (xpath('/row/c/text()', query_to_xml(
                   'select count(*) as c from supabase_migrations.schema_migrations where version = ''20261116213000''',
                   false, true, '')))[1]::text
         end

  -- 7. SECURITY DEFINER functions that write ops tables (DB-06 through /rpc)
  union all
  select 70, 'function exists (SECURITY DEFINER, writes ops tables)', w.obj, null, '(report)',
         (w.oid is not null)::text
    from writers w
  union all
  select 71, 'PUBLIC has EXECUTE', w.obj, 'public', 'false',
         exists (
           select 1 from aclexplode(coalesce(w.proacl, acldefault('f', w.proowner))) a
            where a.grantee = 0 and a.privilege_type = 'EXECUTE'
         )::text
    from writers w where w.oid is not null
  union all
  select 72, 'EXECUTE', w.obj, c.role_name, 'false',
         has_function_privilege(c.role_oid, w.oid, 'EXECUTE')::text
    from writers w cross join client_roles c where w.oid is not null
  union all
  select 73, 'EXECUTE', w.obj, 'service_role', 'true',
         has_function_privilege(r.role_oid, w.oid, 'EXECUTE')::text
    from writers w join roles r on r.role_name = 'service_role' where w.oid is not null
  union all
  select 74, 'client-executable SECURITY DEFINER writers of ops tables (dynamic scan of public)',
         coalesce((select string_agg(s.obj, ', ' order by s.obj) from writer_scan s), '(none)'),
         null, '0', (select count(*) from writer_scan)::text
),
evaluated as (
  select ord, check_name, object, role_name, expected, actual,
         case
           when expected like '(report%' then 'INFO'
           when actual in ('(absent)', '(no ledger table)') then 'INFO'
           when actual is not distinct from expected then 'PASS'
           else 'FAIL'
         end as status
    from checks
)
select ord, check_name, object, role_name, expected, actual, status
  from evaluated
union all
select 999, 'SUMMARY', count(*) filter (where status = 'FAIL') || ' FAIL / '
                       || count(*) filter (where status = 'PASS') || ' PASS / '
                       || count(*) filter (where status = 'INFO') || ' INFO',
       null, '0 FAIL', null,
       case when count(*) filter (where status = 'FAIL') = 0 then 'PASS' else 'FAIL' end
  from evaluated
order by ord, object, role_name nulls first, check_name;

rollback;
