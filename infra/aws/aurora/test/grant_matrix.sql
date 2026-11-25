-- TEST ONLY (BORD-1107): effective privileges of anon/authenticated/service_role and of authenticator (NOINHERIT:
-- its direct grants plus PUBLIC's), one JSON object per line, for the grant-matrix diff between the T1 replay and
-- the Aurora simulator. Read-only.
-- search_path is empty so every name and expression comes out schema-qualified (comparable).
\pset tuples_only on
\pset format unaligned
SET search_path = '';
BEGIN TRANSACTION READ ONLY;
WITH
roles(r) AS (VALUES ('anon'), ('authenticated'), ('service_role'), ('authenticator')),
nsp AS (
  SELECT oid, nspname FROM pg_catalog.pg_namespace
   WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND nspname !~ '^pg_(temp|toast_temp)'
),
ext_member AS (
  SELECT d.classid, d.objid, e.extname
    FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
   WHERE d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.deptype = 'e'
),
rels AS (
  SELECT c.oid, n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
         (SELECT extname FROM ext_member m WHERE m.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND m.objid = c.oid) AS ext
    FROM pg_catalog.pg_class c JOIN nsp n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
),
fns AS (
  SELECT p.oid, n.nspname, p.oid::pg_catalog.regprocedure::text AS sig,
         (SELECT extname FROM ext_member m WHERE m.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND m.objid = p.oid) AS ext
    FROM pg_catalog.pg_proc p JOIN nsp n ON n.oid = p.pronamespace
),
lines AS (
  SELECT pg_catalog.json_build_object(
           'kind', CASE WHEN r.relkind = 'S' THEN 'sequence' ELSE 'table' END,
           'schema', r.nspname, 'name', r.relname, 'role', ro.r, 'ext', r.ext,
           'privs', CASE WHEN r.relkind = 'S' THEN
               (SELECT pg_catalog.array_agg(p ORDER BY p) FROM pg_catalog.unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p
                 WHERE pg_catalog.has_sequence_privilege(ro.r, r.oid, p))
             ELSE
               (SELECT pg_catalog.array_agg(p ORDER BY p)
                  FROM pg_catalog.unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
                 WHERE pg_catalog.has_table_privilege(ro.r, r.oid, p))
             END,
           'column_privs', CASE WHEN r.relkind = 'S' THEN NULL ELSE
               (SELECT pg_catalog.array_agg(p ORDER BY p) FROM pg_catalog.unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p
                 WHERE pg_catalog.has_any_column_privilege(ro.r, r.oid, p))
             END)::text AS line
    FROM rels r CROSS JOIN roles ro
  UNION ALL
  SELECT pg_catalog.json_build_object('kind', 'rls', 'schema', nspname, 'name', relname, 'role', '-', 'ext', ext,
           'privs', ARRAY[relrowsecurity::text, relforcerowsecurity::text])::text
    FROM rels WHERE relkind IN ('r', 'p')
  UNION ALL
  SELECT pg_catalog.json_build_object('kind', 'function', 'schema', f.nspname, 'name', f.sig, 'role', ro.r, 'ext', f.ext,
           'privs', CASE WHEN pg_catalog.has_function_privilege(ro.r, f.oid, 'EXECUTE') THEN ARRAY['EXECUTE'] ELSE ARRAY[]::text[] END)::text
    FROM fns f CROSS JOIN roles ro
  UNION ALL
  SELECT pg_catalog.json_build_object('kind', 'schema', 'schema', n.nspname, 'name', n.nspname, 'role', ro.r, 'ext', NULL,
           'privs', (SELECT pg_catalog.array_agg(p ORDER BY p) FROM pg_catalog.unnest(ARRAY['USAGE', 'CREATE']) p
                      WHERE pg_catalog.has_schema_privilege(ro.r, n.oid, p)))::text
    FROM nsp n CROSS JOIN roles ro
  UNION ALL
  SELECT pg_catalog.json_build_object('kind', 'default_acl', 'schema', coalesce(n.nspname, '-'), 'name', d.defaclobjtype::text,
           'role', coalesce(g.rolname, 'PUBLIC'), 'ext', NULL,
           'privs', (SELECT pg_catalog.array_agg(DISTINCT x2.privilege_type ORDER BY x2.privilege_type)
                       FROM pg_catalog.aclexplode(d.defaclacl) x2 WHERE x2.grantee = x.grantee))::text
    FROM pg_catalog.pg_default_acl d
    LEFT JOIN pg_catalog.pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL (SELECT DISTINCT grantee FROM pg_catalog.aclexplode(d.defaclacl)) x
    LEFT JOIN pg_catalog.pg_roles g ON g.oid = x.grantee
   WHERE d.defaclrole = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'postgres')
  UNION ALL
  SELECT pg_catalog.json_build_object('kind', 'policy', 'schema', p.schemaname, 'name', p.tablename || '/' || p.policyname,
           'role', '-', 'ext', NULL,
           'privs', ARRAY[p.permissive, p.cmd, p.roles::text, coalesce(p.qual, ''), coalesce(p.with_check, '')])::text
    FROM pg_catalog.pg_policies p
)
SELECT line FROM lines ORDER BY line;
ROLLBACK;
