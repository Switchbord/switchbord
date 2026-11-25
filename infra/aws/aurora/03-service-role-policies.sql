-- BORD-1107 (A2) Aurora auth compat: FALLBACK, not part of the default run.
--
-- Use it only if Aurora refuses `ALTER ROLE service_role BYPASSRLS` (the last statement of 00-roles.sql).
-- Supabase's service_role bypasses RLS; without BYPASSRLS the server (all data access is service_role)
-- would see no rows of the RLS tables. This adds one permissive policy per RLS-enabled table:
--   CREATE POLICY sb12_service_role_all ON <table> FOR ALL TO service_role USING (true) WITH CHECK (true)
-- Run as the Aurora master `postgres` after 02-post-restore.sql:
--   psql -X -v ON_ERROR_STOP=1 -d <target db> -f 03-service-role-policies.sql
--   psql -X -v ON_ERROR_STOP=1 -v service_role_rls=policies -d <target db> -f verify.sql
-- Idempotent. Tables created later need the same policy (re-run this file after each migration that
-- creates an RLS table; verify.sql reports the tables that miss it). It does nothing while service_role
-- has BYPASSRLS. Undo: 03-service-role-policies-revert.sql.
-- Known drift vs Supabase while it is in place: pg_policies has one extra policy per RLS table, and any
-- AS RESTRICTIVE policy would still apply to service_role (BYPASSRLS skips those too). verify.sql counts
-- restrictive policies; the migration replay has none.

\set ON_ERROR_STOP 1
SET client_min_messages = notice;

DO $fallback$
DECLARE
  t record;
  added int := 0;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'sb12-aurora-compat: run 03-service-role-policies.sql as the Aurora master role postgres (current_user = %)', current_user;
  END IF;
  IF (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role') THEN
    RAISE NOTICE 'sb12-aurora-compat: service_role has BYPASSRLS; the fallback policies are not needed, nothing changed';
    RETURN;
  END IF;
  FOR t IN
    SELECT n.nspname, c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND c.relrowsecurity
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname !~ '^pg_'
     ORDER BY 1, 2
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies p
       WHERE p.schemaname = t.nspname AND p.tablename = t.relname AND p.policyname = 'sb12_service_role_all'
    ) THEN
      EXECUTE format(
        'CREATE POLICY sb12_service_role_all ON %I.%I AS PERMISSIVE FOR ALL TO service_role USING (true) WITH CHECK (true)',
        t.nspname, t.relname);
      added := added + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'sb12-aurora-compat: added % service_role fallback policies', added;
END
$fallback$;
