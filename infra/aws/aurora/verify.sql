-- BORD-1107 (A2) Aurora auth compat, step 5 of 5: read-only verification.
--
--   psql -X -v ON_ERROR_STOP=1 -d <target db> -f verify.sql
--        [-v expected_public_policies=133]    policies in schema public (2026-11-16 production count)
--        [-v service_role_rls=bypassrls]      or `policies` when 03-service-role-policies.sql is in use
--
-- One line per check: PASS <name> / FAIL <name> :: <detail> / INFO <name> :: <detail>, then a summary.
-- Any FAIL raises an error at the end, so psql exits non-zero under ON_ERROR_STOP. Runs in one
-- READ ONLY transaction and rolls back; the only side effects are transaction-local settings.
-- Run it as the master `postgres` (it reads pg_roles, pg_auth_members, pg_db_role_setting, pg_default_acl).

\set ON_ERROR_STOP 1
\if :{?expected_public_policies}
\else
\set expected_public_policies 133
\endif
\if :{?service_role_rls}
\else
\set service_role_rls bypassrls
\endif
\pset pager off
\pset tuples_only on
\pset format unaligned
SET client_min_messages = warning;

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

-- Behaviour of the auth functions with PostgREST-style claims (dynamic SQL, so missing functions are
-- reported as a FAIL instead of aborting the run).
DO $behaviour$
DECLARE
  got_uid text;
  got_role text;
  got_email text;
  got_aud text;
  res text := 'ok';
BEGIN
  IF to_regprocedure('auth.uid()') IS NULL OR to_regprocedure('auth.role()') IS NULL
     OR to_regprocedure('auth.email()') IS NULL OR to_regprocedure('auth.jwt()') IS NULL THEN
    res := 'auth functions missing';
  ELSE
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claim.role', '', true);
    PERFORM set_config('request.jwt.claim.email', '', true);
    PERFORM set_config('request.jwt.claim', '', true);
    PERFORM set_config('request.jwt.claims',
      '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"verify@example.invalid","aud":"sb12-bridge"}',
      true);
    EXECUTE 'SELECT auth.uid()::text, auth.role(), auth.email(), auth.jwt() ->> ''aud'''
      INTO got_uid, got_role, got_email, got_aud;
    IF got_uid IS DISTINCT FROM '00000000-0000-4000-8000-0000000000a1' OR got_role IS DISTINCT FROM 'authenticated'
       OR got_email IS DISTINCT FROM 'verify@example.invalid' OR got_aud IS DISTINCT FROM 'sb12-bridge' THEN
      res := format('claims JSON gave uid=%s role=%s email=%s aud=%s', got_uid, got_role, got_email, got_aud);
    END IF;
    PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000b2', true);
    EXECUTE 'SELECT auth.uid()::text' INTO got_uid;
    IF got_uid IS DISTINCT FROM '00000000-0000-4000-8000-0000000000b2' THEN
      res := res || '; legacy request.jwt.claim.sub not preferred (got ' || coalesce(got_uid, 'null') || ')';
    END IF;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SELECT auth.uid()::text, auth.jwt()::text' INTO got_uid, got_aud;
    IF got_uid IS NOT NULL OR got_aud IS NOT NULL THEN
      res := res || '; no claims must give NULL';
    END IF;
  END IF;
  PERFORM set_config('sb12.verify_auth_behaviour', res, true);
END
$behaviour$;

WITH RECURSIVE
params AS (
  SELECT :'expected_public_policies'::int AS expected_policies, :'service_role_rls'::text AS sr_mode
),
api(rolname) AS (VALUES ('anon'::name), ('authenticated'), ('service_role')),
four(rolname) AS (SELECT rolname FROM api UNION ALL SELECT 'authenticator'::name),
want_settings(rolname, setting) AS (
  VALUES ('anon'::name, 'statement_timeout=3s'), ('anon', 'idle_in_transaction_session_timeout=8s'),
         ('authenticated', 'statement_timeout=8s'), ('authenticated', 'idle_in_transaction_session_timeout=15s'),
         ('service_role', 'statement_timeout=60s'), ('service_role', 'idle_in_transaction_session_timeout=30s'),
         ('service_role', 'lock_timeout=15s'),
         ('authenticator', 'statement_timeout=8s'), ('authenticator', 'lock_timeout=8s')
),
have_settings AS (
  SELECT r.rolname, unnest(s.setconfig) AS setting
    FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
   WHERE s.setdatabase = 0 AND r.rolname IN (SELECT rolname FROM four)
),
stubs(rolname) AS (
  VALUES ('supabase_admin'::name), ('supabase_auth_admin'), ('supabase_storage_admin'), ('supabase_realtime_admin'),
         ('supabase_replication_admin'), ('supabase_read_only_user'), ('supabase_etl_admin'),
         ('supabase_functions_admin'), ('supabase_privileged_role'), ('dashboard_user'), ('pgbouncer'),
         ('cli_login_postgres'), ('switchbord_vault_reader')
),
auth_fns(fname, signature, rettype, body_md5) AS (
  VALUES ('uid', 'auth.uid()', 'uuid', 'cdef18c69c4f4cbbced2eaf81e628b49'),
         ('role', 'auth.role()', 'text', 'f31486fed08a7402e89d4aa71b0ad273'),
         ('email', 'auth.email()', 'text', 'd83fa9609bbd5e95512922e407b4141d'),
         ('jwt', 'auth.jwt()', 'jsonb', '2db09c3fc855ba90e71d3ae28cfadae3')
),
auth_fn_state AS (
  SELECT f.fname, f.signature, f.rettype, f.body_md5, p.oid, p.prorettype::regtype::text AS got_rettype,
         l.lanname, p.provolatile, p.prosecdef, p.proconfig, md5(p.prosrc) AS got_md5,
         pg_get_userbyid(p.proowner) AS owner
    FROM auth_fns f
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature)
    LEFT JOIN pg_language l ON l.oid = p.prolang
),
reach(oid) AS (
  SELECT am.roleid FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member WHERE m.rolname = 'authenticator'
  UNION
  SELECT am.roleid FROM pg_auth_members am JOIN reach ON am.member = reach.oid
),
rls_tables AS (
  SELECT n.nspname, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p') AND c.relrowsecurity
     AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
),
api_schemas(nspname) AS (
  SELECT s FROM unnest(ARRAY['public', 'extensions', 'auth', 'storage', 'graphql_public']) s
   WHERE to_regnamespace(s) IS NOT NULL OR s IN ('public', 'extensions', 'auth')
),
def_expected AS (
  SELECT s.nspname, o.objtype, a.rolname, p.privilege_type
    FROM (VALUES ('public'::name), ('storage')) s(nspname)
    CROSS JOIN (VALUES ('r'::"char"), ('S'), ('f')) o(objtype)
    CROSS JOIN api a
    CROSS JOIN LATERAL (
      SELECT DISTINCT x.privilege_type
        FROM aclexplode(acldefault(CASE o.objtype WHEN 'S' THEN 's'::"char" ELSE o.objtype END,
                                  (SELECT oid FROM pg_roles WHERE rolname = 'postgres'))) x
    ) p
   WHERE to_regnamespace(s.nspname) IS NOT NULL
),
-- Every default ACL entry of postgres (global ones as schema '-', PUBLIC as 'PUBLIC'), except postgres's own
-- privileges on the objects it creates: check 160 compares this with def_expected in both directions.
def_have AS (
  SELECT coalesce(n.nspname, '-') AS nspname, d.defaclobjtype AS objtype, coalesce(r.rolname, 'PUBLIC') AS rolname,
         x.privilege_type
    FROM pg_default_acl d
    LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) x
    LEFT JOIN pg_roles r ON r.oid = x.grantee
   WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = 'postgres') AND x.grantee <> d.defaclrole
),
-- Direct ACL entries for authenticator in every non-system schema (it must hold none: SET ROLE to itself always
-- works, so a role=authenticator token would get them). Not only the schemas PostgREST exposes (public, storage,
-- graphql_public): INVOKER functions and views reach auth, app, app_private and the rest. authenticator holds no
-- direct ACL entry in any schema on the T1 replay or the simulator, so a schema-wide check cannot fail by mistake.
user_nsp AS (
  SELECT oid, nspname FROM pg_namespace WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname !~ '^pg_'
),
authn_direct(obj, priv) AS (
  SELECT format('%I.%I', n.nspname, c.relname), x.privilege_type
    FROM pg_class c JOIN user_nsp n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(c.relacl) x
   WHERE x.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'authenticator')
  UNION ALL
  SELECT format('%I.%I.%I', n.nspname, c.relname, a.attname), x.privilege_type
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN user_nsp n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(a.attacl) x
   WHERE x.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'authenticator')
  UNION ALL
  SELECT format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)), x.privilege_type
    FROM pg_proc p JOIN user_nsp n ON n.oid = p.pronamespace CROSS JOIN LATERAL aclexplode(p.proacl) x
   WHERE x.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'authenticator')
  UNION ALL
  SELECT 'schema ' || n.nspname, x.privilege_type
    FROM pg_namespace nn JOIN user_nsp n ON n.oid = nn.oid CROSS JOIN LATERAL aclexplode(nn.nspacl) x
   WHERE x.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'authenticator')
),
-- RT change capture (BORD-1102, supabase/migrations/20261118200500_realtime_change_capture.sql): the public
-- realtime_* tables and RPCs are server-only, and the app.realtime_* capture functions are for nobody. Supabase's
-- default privileges (kept by 02) give every new public table to anon/authenticated, so only RT's explicit REVOKEs
-- keep clients out; checks 186-188 pin that. Names are schema-qualified by format(), never by ::regclass::text
-- (that drops `public.` under verify's search_path).
rt_rels AS (
  SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS rel, c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'app') AND c.relname LIKE 'realtime\_%' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
),
rt_client_privs(rel, rolname, priv) AS (
  SELECT r.rel, a.rolname, p.priv
    FROM rt_rels r
    CROSS JOIN (VALUES ('anon'::name), ('authenticated')) a(rolname)
    CROSS JOIN LATERAL (
      SELECT t.priv
        FROM unnest(CASE WHEN r.relkind = 'S' THEN ARRAY['USAGE', 'SELECT', 'UPDATE']
                         ELSE ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] END) t(priv)
       WHERE CASE WHEN r.relkind = 'S' THEN has_sequence_privilege(a.rolname, r.oid, t.priv)
                  ELSE has_table_privilege(a.rolname, r.oid, t.priv) END
      UNION ALL
      SELECT 'column ' || t.priv
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) t(priv)
       WHERE r.relkind <> 'S' AND has_any_column_privilege(a.rolname, r.oid, t.priv)
         AND NOT has_table_privilege(a.rolname, r.oid, t.priv)
    ) p
),
rt_fns AS (
  SELECT p.oid, format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) AS sig,
         p.proacl, p.proowner
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'app') AND p.proname LIKE 'realtime\_%'
),
rt_client_exec(sig, grantee) AS (
  SELECT f.sig, a.rolname::text FROM rt_fns f CROSS JOIN (VALUES ('anon'::name), ('authenticated')) a(rolname)
   WHERE has_function_privilege(a.rolname, f.oid, 'EXECUTE')
  UNION ALL
  SELECT f.sig, 'PUBLIC' FROM rt_fns f
   WHERE EXISTS (SELECT 1 FROM aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) x
                  WHERE x.grantee = 0 AND x.privilege_type = 'EXECUTE')
),
-- RT's whole object set and exactly what RT's migration grants service_role (lines 180-190, 423-427 and 799-813
-- of that file): the 5 app.realtime_* functions are revoked from everyone, service_role included.
rt_service_role_expected(kind, obj, want) AS (
  VALUES ('table', 'public.realtime_capture_settings', ARRAY['SELECT']),
         ('table', 'public.realtime_workspace_state', ARRAY['INSERT', 'SELECT']),
         ('table', 'public.realtime_changes', ARRAY['DELETE', 'SELECT']),
         ('table', 'public.realtime_publish_cursors', ARRAY['INSERT', 'SELECT', 'UPDATE']),
         ('function', 'public.realtime_claim_publish_batch(uuid, text, integer, integer)', ARRAY['EXECUTE']),
         ('function', 'public.realtime_complete_publish(uuid, text, bigint)', ARRAY['EXECUTE']),
         ('function', 'public.realtime_release_publish(uuid, text)', ARRAY['EXECUTE']),
         ('function', 'public.realtime_pending_workspaces(integer, integer)', ARRAY['EXECUTE']),
         ('function', 'public.realtime_changes_since(uuid, bigint, integer)', ARRAY['EXECUTE']),
         ('function', 'public.realtime_ensure_workspace_state(uuid)', ARRAY['EXECUTE']),
         ('function', 'public.realtime_prune_changes(interval, integer)', ARRAY['EXECUTE']),
         ('function', 'app.realtime_record_change(uuid, text, uuid, uuid, jsonb)', '{}'::text[]),
         ('function', 'app.realtime_capture_message()', '{}'::text[]),
         ('function', 'app.realtime_capture_conversation()', '{}'::text[]),
         ('function', 'app.realtime_capture_draft()', '{}'::text[]),
         ('function', 'app.realtime_rotate_channel_key()', '{}'::text[])
),
-- The expected objects that exist, by OID (an expected table must be an ordinary table). Check 188 is
-- all-or-nothing: none of them (RT's migration not applied yet) or all of them, and no other realtime_* object.
rt_present(kind, obj, want, oid) AS (
  SELECT e.kind, e.obj, e.want, c.oid
    FROM rt_service_role_expected e
    JOIN pg_class c ON c.oid = CASE WHEN e.kind = 'table' THEN to_regclass(e.obj) END AND c.relkind = 'r'
  UNION ALL
  SELECT e.kind, e.obj, e.want, p.oid
    FROM rt_service_role_expected e
    JOIN pg_proc p ON p.oid = CASE WHEN e.kind = 'function' THEN to_regprocedure(e.obj) END
),
-- Column-only privileges count as 'column X'.
rt_service_role_state AS (
  SELECT e.obj, e.want,
         CASE e.kind
           WHEN 'table' THEN
             (SELECT coalesce(array_agg(t.priv ORDER BY t.priv COLLATE "C"), '{}') FROM (
                SELECT u.priv FROM unnest(ARRAY['DELETE', 'INSERT', 'MAINTAIN', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE']) u(priv)
                 WHERE has_table_privilege('service_role', e.oid, u.priv)
                UNION ALL
                SELECT 'column ' || u.priv FROM unnest(ARRAY['INSERT', 'REFERENCES', 'SELECT', 'UPDATE']) u(priv)
                 WHERE has_any_column_privilege('service_role', e.oid, u.priv)
                   AND NOT has_table_privilege('service_role', e.oid, u.priv)) t)
           ELSE CASE WHEN has_function_privilege('service_role', e.oid, 'EXECUTE')
                     THEN ARRAY['EXECUTE'] ELSE '{}'::text[] END
         END AS have
    FROM rt_present e
),
-- realtime_* objects in public/app that are not one of RT's (renamed, re-created as another kind, or new).
rt_unknown(obj) AS (
  SELECT r.rel FROM rt_rels r WHERE r.oid NOT IN (SELECT oid FROM rt_present WHERE kind = 'table')
  UNION ALL
  SELECT f.sig FROM rt_fns f WHERE f.oid NOT IN (SELECT oid FROM rt_present WHERE kind = 'function')
),
-- Policies named like the 03 fallback that are not the fallback here: check 185.
fallback_bad AS (
  SELECT schemaname, tablename, permissive, cmd, roles FROM pg_policies
   WHERE policyname = 'sb12_service_role_all'
     AND ((SELECT sr_mode FROM params) = 'bypassrls'
          OR NOT (permissive = 'PERMISSIVE' AND roles = '{service_role}' AND cmd = 'ALL' AND qual = 'true' AND with_check = 'true'))
),
event_state AS (
  SELECT t.evtname, t.event, e.evtevent, e.evtenabled, e.evtfoid,
         to_regprocedure(t.fn) AS want_fn, md5(p.prosrc) AS got_md5, t.body_md5
    FROM (VALUES ('pgrst_ddl_watch'::name, 'ddl_command_end', 'extensions.pgrst_ddl_watch()', '7f27b8118fea5c88b0164331292859e3'),
                 ('pgrst_drop_watch', 'sql_drop', 'extensions.pgrst_drop_watch()', 'bc09cc3003d66f91844af4cb05e203b7')
         ) t(evtname, event, fn, body_md5)
    LEFT JOIN pg_event_trigger e ON e.evtname = t.evtname
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(t.fn)
),
checks(ord, kind, name, ok, detail) AS (
  SELECT 10, 'check', 'roles_exist',
         (SELECT count(*) FROM pg_roles WHERE rolname IN (SELECT rolname FROM four)) = 4,
         'missing: ' || coalesce((SELECT string_agg(f.rolname, ',') FROM four f
                                   WHERE NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = f.rolname)), '')
  UNION ALL
  SELECT 20, 'check', 'api_roles_nologin_inherit',
         coalesce(bool_and(NOT rolcanlogin AND rolinherit), false) AND count(*) = 3,
         string_agg(rolname || CASE WHEN rolcanlogin THEN ' LOGIN' ELSE '' END
                    || CASE WHEN NOT rolinherit THEN ' NOINHERIT' ELSE '' END, ', ')
           FILTER (WHERE rolcanlogin OR NOT rolinherit)
    FROM pg_roles WHERE rolname IN (SELECT rolname FROM api)
  UNION ALL
  SELECT 30, 'check', 'authenticator_login_noinherit',
         coalesce(bool_and(rolcanlogin AND NOT rolinherit), false),
         string_agg('login=' || rolcanlogin || ' inherit=' || rolinherit, '')
    FROM pg_roles WHERE rolname = 'authenticator'
  UNION ALL
  SELECT 40, 'check', 'no_superuser_createrole_createdb_replication',
         NOT coalesce(bool_or(rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication), false),
         string_agg(rolname, ', ') FILTER (WHERE rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication)
    FROM pg_roles WHERE rolname IN (SELECT rolname FROM four)
  UNION ALL
  SELECT 50, 'check', 'bypassrls_only_on_service_role',
         NOT coalesce(bool_or(rolbypassrls), false),
         string_agg(rolname, ', ') FILTER (WHERE rolbypassrls)
    FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'authenticator')
  UNION ALL
  SELECT 55, 'check', 'service_role_rls_' || (SELECT sr_mode FROM params),
         CASE (SELECT sr_mode FROM params)
           WHEN 'bypassrls' THEN coalesce((SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role'), false)
           WHEN 'policies' THEN coalesce((SELECT NOT rolbypassrls FROM pg_roles WHERE rolname = 'service_role'), false)
             AND NOT EXISTS (SELECT 1 FROM rls_tables t WHERE NOT EXISTS (
                   SELECT 1 FROM pg_policies p WHERE p.schemaname = t.nspname AND p.tablename = t.relname
                      AND p.policyname = 'sb12_service_role_all' AND p.roles = '{service_role}'
                      AND p.cmd = 'ALL' AND p.qual = 'true' AND p.with_check = 'true'))
           ELSE false
         END,
         CASE (SELECT sr_mode FROM params)
           WHEN 'bypassrls' THEN 'service_role rolbypassrls=' || coalesce((SELECT rolbypassrls::text FROM pg_roles WHERE rolname = 'service_role'), 'missing')
           WHEN 'policies' THEN 'rls tables without sb12_service_role_all: ' || (
             SELECT count(*) || coalesce(' (' || string_agg(t.nspname || '.' || t.relname, ', ') || ')', '')
               FROM (SELECT * FROM rls_tables t WHERE NOT EXISTS (
                       SELECT 1 FROM pg_policies p WHERE p.schemaname = t.nspname AND p.tablename = t.relname
                          AND p.policyname = 'sb12_service_role_all') LIMIT 5) t)
           ELSE 'service_role_rls must be bypassrls or policies'
         END
  UNION ALL
  SELECT 60, 'check', 'authenticator_member_of_exactly_api_roles',
         coalesce((SELECT array_agg(DISTINCT r.rolname::text ORDER BY r.rolname::text)
                     FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
                    WHERE m.rolname = 'authenticator'), '{}') = ARRAY['anon', 'authenticated', 'service_role']
         AND NOT EXISTS (SELECT 1 FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member
                          WHERE m.rolname = 'authenticator' AND (am.inherit_option OR NOT am.set_option OR am.admin_option)),
         'member of: ' || coalesce((SELECT string_agg(DISTINCT r.rolname || CASE WHEN am.inherit_option THEN '(inherit)' ELSE '' END
                                                      || CASE WHEN am.admin_option THEN '(admin)' ELSE '' END, ', ')
                                      FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid
                                      JOIN pg_roles m ON m.oid = am.member WHERE m.rolname = 'authenticator'), 'nothing')
  UNION ALL
  SELECT 70, 'check', 'authenticator_reaches_only_api_roles',
         coalesce((SELECT array_agg(r.rolname::text ORDER BY r.rolname::text) FROM pg_roles r WHERE r.oid IN (SELECT oid FROM reach)), '{}')
           = ARRAY['anon', 'authenticated', 'service_role'],
         'reachable: ' || coalesce((SELECT string_agg(r.rolname, ', ' ORDER BY r.rolname) FROM pg_roles r WHERE r.oid IN (SELECT oid FROM reach)), 'nothing')
  UNION ALL
  SELECT 80, 'check', 'api_roles_member_of_nothing',
         NOT EXISTS (SELECT 1 FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member WHERE m.rolname IN (SELECT rolname FROM api)),
         (SELECT string_agg(m.rolname || ' -> ' || r.rolname, ', ')
            FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member JOIN pg_roles r ON r.oid = am.roleid
           WHERE m.rolname IN (SELECT rolname FROM api))
  UNION ALL
  SELECT 90, 'check', 'api_role_members_only_authenticator_and_master',
         NOT EXISTS (SELECT 1 FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member JOIN pg_roles r ON r.oid = am.roleid
                      WHERE r.rolname IN (SELECT rolname FROM four)
                        AND NOT (m.rolname = 'postgres' OR (m.rolname = 'authenticator' AND r.rolname IN (SELECT rolname FROM api)))),
         (SELECT string_agg(m.rolname || ' -> ' || r.rolname, ', ')
            FROM pg_auth_members am JOIN pg_roles m ON m.oid = am.member JOIN pg_roles r ON r.oid = am.roleid
           WHERE r.rolname IN (SELECT rolname FROM four)
             AND NOT (m.rolname = 'postgres' OR (m.rolname = 'authenticator' AND r.rolname IN (SELECT rolname FROM api))))
  UNION ALL
  SELECT 100, 'check', 'role_settings_as_measured',
         NOT EXISTS (SELECT rolname, setting FROM want_settings EXCEPT SELECT rolname, setting FROM have_settings)
         AND NOT EXISTS (SELECT rolname, setting FROM have_settings EXCEPT SELECT rolname, setting FROM want_settings)
         AND NOT EXISTS (SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
                          WHERE s.setdatabase <> 0 AND r.rolname IN (SELECT rolname FROM four)),
         concat_ws('; ',
           'missing: ' || (SELECT string_agg(rolname || ' ' || setting, ', ') FROM (SELECT rolname, setting FROM want_settings EXCEPT SELECT rolname, setting FROM have_settings) x),
           'unexpected: ' || (SELECT string_agg(rolname || ' ' || setting, ', ') FROM (SELECT rolname, setting FROM have_settings EXCEPT SELECT rolname, setting FROM want_settings) x),
           'per-database settings: ' || (SELECT string_agg(r.rolname, ', ') FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
                                          WHERE s.setdatabase <> 0 AND r.rolname IN (SELECT rolname FROM four)))
  UNION ALL
  SELECT 105, 'check', 'postgres_search_path_as_measured',
         EXISTS (SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
                  WHERE r.rolname = 'postgres' AND s.setdatabase = 0
                    AND 'search_path="\$user", public, extensions' = ANY (s.setconfig)),
         (SELECT array_to_string(s.setconfig, '; ') FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
           WHERE r.rolname = 'postgres' AND s.setdatabase = 0)
  UNION ALL
  SELECT 110, 'check', 'platform_role_stubs_nologin',
         NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN (SELECT rolname FROM stubs)
                       AND (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolreplication OR r.rolcreaterole OR r.rolcreatedb)),
         (SELECT string_agg(r.rolname, ', ') FROM pg_roles r WHERE r.rolname IN (SELECT rolname FROM stubs)
             AND (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolreplication OR r.rolcreaterole OR r.rolcreatedb))
  UNION ALL
  SELECT 120, 'check', 'auth_functions_shape',
         NOT EXISTS (SELECT 1 FROM auth_fn_state
                      WHERE oid IS NULL OR got_rettype <> rettype OR lanname <> 'sql' OR provolatile <> 's'
                         OR prosecdef OR proconfig IS NOT NULL),
         (SELECT string_agg(signature || CASE WHEN oid IS NULL THEN ' missing' ELSE ' returns ' || got_rettype || ' ' || lanname
                                                || ' volatile=' || provolatile::text || ' secdef=' || prosecdef END, ', ')
            FROM auth_fn_state
           WHERE oid IS NULL OR got_rettype <> rettype OR lanname <> 'sql' OR provolatile <> 's' OR prosecdef OR proconfig IS NOT NULL)
  UNION ALL
  SELECT 125, 'check', 'auth_function_bodies_match_gotrue',
         NOT EXISTS (SELECT 1 FROM auth_fn_state WHERE got_md5 IS DISTINCT FROM body_md5),
         (SELECT string_agg(signature || ' md5=' || coalesce(got_md5, 'missing'), ', ') FROM auth_fn_state WHERE got_md5 IS DISTINCT FROM body_md5)
  UNION ALL
  SELECT 130, 'check', 'auth_functions_read_postgrest_claims',
         current_setting('sb12.verify_auth_behaviour', true) = 'ok',
         current_setting('sb12.verify_auth_behaviour', true)
  UNION ALL
  SELECT 140, 'check', 'auth_functions_executable_by_api_roles',
         NOT EXISTS (SELECT 1 FROM auth_fn_state f CROSS JOIN api a
                      WHERE f.oid IS NULL OR NOT has_function_privilege(a.rolname, f.oid, 'EXECUTE')),
         (SELECT string_agg(a.rolname || ' ' || f.signature, ', ') FROM auth_fn_state f CROSS JOIN api a
           WHERE f.oid IS NULL OR NOT has_function_privilege(a.rolname, f.oid, 'EXECUTE'))
  UNION ALL
  SELECT 145, 'check', 'nothing_owned_by_api_roles',
         NOT EXISTS (SELECT 1 FROM pg_class WHERE relowner IN (SELECT oid FROM pg_roles WHERE rolname IN (SELECT rolname FROM four)))
         AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE proowner IN (SELECT oid FROM pg_roles WHERE rolname IN (SELECT rolname FROM four)))
         AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner IN (SELECT oid FROM pg_roles WHERE rolname IN (SELECT rolname FROM four))),
         (SELECT string_agg(x, ', ') FROM (
            SELECT c.oid::regclass::text AS x FROM pg_class c WHERE c.relowner IN (SELECT oid FROM pg_roles WHERE rolname IN (SELECT rolname FROM four))
            UNION ALL SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.proowner IN (SELECT oid FROM pg_roles WHERE rolname IN (SELECT rolname FROM four))
            UNION ALL SELECT n.nspname::text FROM pg_namespace n WHERE n.nspowner IN (SELECT oid FROM pg_roles WHERE rolname IN (SELECT rolname FROM four))
            LIMIT 10) o)
  UNION ALL
  SELECT 147, 'check', 'authenticator_holds_no_direct_privileges',
         NOT EXISTS (SELECT 1 FROM authn_direct),
         (SELECT string_agg(obj || ' ' || priv, ', ') FROM (SELECT * FROM authn_direct ORDER BY 1, 2 LIMIT 10) x)
  UNION ALL
  SELECT 150, 'check', 'api_schema_usage_without_create',
         NOT EXISTS (SELECT 1 FROM api_schemas s CROSS JOIN api a
                      WHERE to_regnamespace(s.nspname) IS NULL
                         OR NOT has_schema_privilege(a.rolname, s.nspname, 'USAGE')
                         OR has_schema_privilege(a.rolname, s.nspname, 'CREATE')),
         (SELECT string_agg(a.rolname || '@' || s.nspname || CASE WHEN to_regnamespace(s.nspname) IS NULL THEN ' schema missing'
                              WHEN NOT has_schema_privilege(a.rolname, s.nspname, 'USAGE') THEN ' no USAGE' ELSE ' has CREATE' END, ', ')
            FROM api_schemas s CROSS JOIN api a
           WHERE to_regnamespace(s.nspname) IS NULL OR NOT has_schema_privilege(a.rolname, s.nspname, 'USAGE')
              OR has_schema_privilege(a.rolname, s.nspname, 'CREATE'))
  UNION ALL
  SELECT 160, 'check', 'default_privileges_of_postgres_as_supabase',
         NOT EXISTS (SELECT * FROM def_expected EXCEPT SELECT * FROM def_have)
         AND NOT EXISTS (SELECT * FROM def_have EXCEPT SELECT * FROM def_expected)
         AND EXISTS (SELECT 1 FROM def_expected),
         concat_ws('; ',
           'missing: ' || (SELECT string_agg(DISTINCT nspname || '/' || objtype::text || '/' || rolname, ', ')
                             FROM (SELECT * FROM def_expected EXCEPT SELECT * FROM def_have) x),
           'unexpected: ' || (SELECT string_agg(k || ' ' || privs, ', ') FROM (
                                SELECT nspname || '/' || objtype::text || '/' || rolname AS k, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privs
                                  FROM (SELECT * FROM def_have EXCEPT SELECT * FROM def_expected) x GROUP BY 1 ORDER BY 1) y))
  UNION ALL
  SELECT 170, 'check', 'postgrest_ddl_watch_event_triggers',
         NOT EXISTS (SELECT 1 FROM event_state
                      WHERE evtfoid IS NULL OR evtevent <> event OR evtenabled NOT IN ('O', 'A')
                         OR evtfoid IS DISTINCT FROM want_fn OR got_md5 IS DISTINCT FROM body_md5),
         (SELECT string_agg(evtname || CASE WHEN evtfoid IS NULL THEN ' missing' ELSE ' event=' || evtevent || ' enabled=' || evtenabled::text
                                              || ' fn_ok=' || (evtfoid IS NOT DISTINCT FROM want_fn) || ' body_ok=' || (got_md5 IS NOT DISTINCT FROM body_md5) END, ', ')
            FROM event_state
           WHERE evtfoid IS NULL OR evtevent <> event OR evtenabled NOT IN ('O', 'A') OR evtfoid IS DISTINCT FROM want_fn
              OR got_md5 IS DISTINCT FROM body_md5)
  UNION ALL
  SELECT 180, 'check', 'public_policy_count',
         (SELECT count(*) FROM pg_policies WHERE schemaname = 'public'
             AND NOT (policyname = 'sb12_service_role_all' AND roles = '{service_role}' AND cmd = 'ALL' AND qual = 'true' AND with_check = 'true'))
           = (SELECT expected_policies FROM params),
         (SELECT count(*) FROM pg_policies WHERE schemaname = 'public'
             AND NOT (policyname = 'sb12_service_role_all' AND roles = '{service_role}' AND cmd = 'ALL' AND qual = 'true' AND with_check = 'true'))
           || ' (expected ' || (SELECT expected_policies FROM params) || ')'
  UNION ALL
  -- The 03 fallback policy is recognised by its exact shape, never by its name alone, and in bypassrls mode none
  -- may be left (a forgotten revert, or a same-named policy that opens a table to anon/authenticated).
  SELECT 185, 'check', 'fallback_policies_exact_shape_' || (SELECT sr_mode FROM params),
         NOT EXISTS (SELECT 1 FROM fallback_bad),
         (SELECT count(*) FROM fallback_bad) || ' policies: '
           || (SELECT string_agg(schemaname || '.' || tablename || ' ' || permissive || ' ' || cmd || ' roles=' || roles::text, ', ')
                 FROM (SELECT * FROM fallback_bad ORDER BY schemaname, tablename LIMIT 10) p)
  UNION ALL
  SELECT 186, 'check', 'no_client_privileges_on_realtime_relations',
         NOT EXISTS (SELECT 1 FROM rt_client_privs),
         (SELECT string_agg(rel || ' ' || rolname || ' ' || privs, ', ') FROM (
            SELECT rel, rolname, string_agg(priv, ',' ORDER BY priv) AS privs FROM rt_client_privs GROUP BY 1, 2 ORDER BY 1, 2 LIMIT 10) x)
  UNION ALL
  SELECT 187, 'check', 'no_client_execute_on_realtime_functions',
         NOT EXISTS (SELECT 1 FROM rt_client_exec),
         (SELECT string_agg(sig || ' to ' || grantee, ', ') FROM (SELECT * FROM rt_client_exec ORDER BY 1, 2 LIMIT 10) x)
  UNION ALL
  SELECT 188, 'check', 'realtime_service_role_privileges_as_migration',
         NOT EXISTS (SELECT 1 FROM rt_service_role_state WHERE NOT (have @> want AND have <@ want))
         AND (SELECT count(*) FROM rt_service_role_state) IN (0, (SELECT count(*) FROM rt_service_role_expected))
         AND NOT EXISTS (SELECT 1 FROM rt_unknown),
         'present ' || (SELECT count(*) FROM rt_service_role_state) || '/' || (SELECT count(*) FROM rt_service_role_expected)
           || CASE WHEN (SELECT count(*) FROM rt_service_role_state) > 0 THEN
                coalesce('; missing: ' || (SELECT string_agg(e.obj, ', ' ORDER BY e.obj COLLATE "C") FROM rt_service_role_expected e
                                            WHERE NOT EXISTS (SELECT 1 FROM rt_present p WHERE p.obj = e.obj)), '')
              ELSE '' END
           || '; differing: ' || coalesce((SELECT string_agg(obj || ' has ' || coalesce(nullif(array_to_string(have, ','), ''), 'nothing')
                                                             || ' want ' || coalesce(nullif(array_to_string(want, ','), ''), 'nothing'), ', ' ORDER BY obj COLLATE "C")
                                             FROM rt_service_role_state WHERE NOT (have @> want AND have <@ want)), 'none')
           || '; unknown: ' || coalesce((SELECT string_agg(obj, ', ' ORDER BY obj COLLATE "C") FROM rt_unknown), 'none')
  UNION ALL
  SELECT 190, 'info', 'policies_using_auth_functions',
         NULL,
         (SELECT count(DISTINCT d.objid)::text FROM pg_depend d
           WHERE d.classid = 'pg_policy'::regclass AND d.refclassid = 'pg_proc'::regclass
             AND d.refobjid IN (SELECT oid FROM auth_fn_state WHERE oid IS NOT NULL))
  UNION ALL
  SELECT 195, 'info', 'restrictive_policies',
         NULL, (SELECT count(*)::text FROM pg_policies WHERE permissive = 'RESTRICTIVE')
  UNION ALL
  SELECT 200, 'info', 'rls_enabled_tables',
         NULL, (SELECT string_agg(nspname || '=' || n, ', ' ORDER BY nspname) FROM (SELECT nspname, count(*) n FROM rls_tables GROUP BY 1) x)
  UNION ALL
  SELECT 210, 'info', 'public_tables_with_select',
         NULL, (SELECT string_agg(a.rolname || '=' || (SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
                                                         AND c.relkind IN ('r', 'p', 'v', 'm') AND has_table_privilege(a.rolname, c.oid, 'SELECT')), ', ')
                  FROM api a)
  UNION ALL
  SELECT 215, 'info', 'realtime_objects',
         NULL, 'relations=' || (SELECT count(*) FROM rt_rels) || ' functions=' || (SELECT count(*) FROM rt_fns)
               || ' in public/app (RT migration objects present: ' || (SELECT count(*) FROM rt_service_role_state)
               || '/' || (SELECT count(*) FROM rt_service_role_expected) || ')'
  UNION ALL
  SELECT 220, 'info', 'login_roles',
         NULL, (SELECT string_agg(rolname, ', ' ORDER BY rolname) FROM pg_roles WHERE rolcanlogin)
  UNION ALL
  SELECT 230, 'info', 'extensions',
         NULL, (SELECT string_agg(extname || ' ' || extversion, ', ' ORDER BY extname) FROM pg_extension)
)
SELECT string_agg(CASE WHEN kind = 'info' THEN 'INFO ' WHEN ok THEN 'PASS ' ELSE 'FAIL ' END || name
                  || CASE WHEN coalesce(detail, '') <> '' AND (kind = 'info' OR NOT coalesce(ok, false)) THEN ' :: ' || detail ELSE '' END,
                  E'\n' ORDER BY ord) AS verify_report,
       count(*) FILTER (WHERE kind = 'check' AND ok) AS verify_pass,
       count(*) FILTER (WHERE kind = 'check' AND NOT coalesce(ok, false)) AS verify_fail
  FROM checks \gset
\echo :verify_report
\echo verify.sql summary: :verify_pass PASS, :verify_fail FAIL
SELECT (:verify_fail = 0) AS verify_ok \gset
ROLLBACK;
\if :verify_ok
\else
DO $fail$ BEGIN RAISE EXCEPTION 'verify.sql: at least one check FAILED (see the FAIL lines above)'; END $fail$;
\endif
