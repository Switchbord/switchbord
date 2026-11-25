-- BORD-1107 (A2) Aurora auth compat, step 4 of 5: after pg_restore, in the restored database.
--
-- Run as the Aurora master `postgres`:
--   psql -X -v ON_ERROR_STOP=1 -d <target db> -f 02-post-restore.sql
-- Idempotent. What it sets, as on Supabase:
--   1. USAGE on the API schemas for anon, authenticated, service_role (the dump's ACL entries normally
--      restore these already; this makes them explicit).
--   2. Default privileges for objects that `postgres` creates later (every future migration runs as the
--      master): tables and sequences ALL, functions EXECUTE, for anon/authenticated/service_role, in public
--      and storage. Supabase has exactly these for postgres (pg_default_acl of the replay).
--   3. PostgREST's schema-cache reload on DDL: extensions.pgrst_ddl_watch()/pgrst_drop_watch() with
--      Supabase's bodies, and the two event triggers. The event triggers need an RDS allowance
--      (rds_superuser may create event triggers; a plain non-superuser may not), so they come last; if
--      Aurora refuses them, everything else is applied and PostgREST needs NOTIFY pgrst, 'reload schema'
--      after each migration instead.

\set ON_ERROR_STOP 1
SET client_min_messages = warning;

DO $guard$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'sb12-aurora-compat: run 02-post-restore.sql as the Aurora master role postgres (current_user = %)', current_user;
  END IF;
  IF to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'sb12-aurora-compat: auth.uid() is missing: run 01-auth-shim.sql before the restore';
  END IF;
END
$guard$;

-- 1. Schema USAGE.
DO $usage$
DECLARE
  s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['public', 'extensions', 'auth', 'storage', 'graphql_public'] LOOP
    IF to_regnamespace(s) IS NOT NULL THEN
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated, service_role', s);
    END IF;
  END LOOP;
END
$usage$;

-- 2. Default privileges for objects created later by postgres.
DO $defaults$
DECLARE
  s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['public', 'storage'] LOOP
    IF to_regnamespace(s) IS NOT NULL THEN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I GRANT ALL ON TABLES TO anon, authenticated, service_role', s);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I GRANT ALL ON SEQUENCES TO anon, authenticated, service_role', s);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role', s);
    END IF;
  END LOOP;
END
$defaults$;

-- 3. PostgREST DDL watch. Function bodies copied from the Supabase image (pg_get_functiondef on the T1
--    harness, public.ecr.aws/supabase/postgres:17.6.1.063); verify.sql pins their md5.
CREATE SCHEMA IF NOT EXISTS extensions;

CREATE OR REPLACE FUNCTION extensions.pgrst_ddl_watch()
RETURNS event_trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN SELECT * FROM pg_event_trigger_ddl_commands()
  LOOP
    IF cmd.command_tag IN (
      'CREATE SCHEMA', 'ALTER SCHEMA'
    , 'CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO', 'ALTER TABLE'
    , 'CREATE FOREIGN TABLE', 'ALTER FOREIGN TABLE'
    , 'CREATE VIEW', 'ALTER VIEW'
    , 'CREATE MATERIALIZED VIEW', 'ALTER MATERIALIZED VIEW'
    , 'CREATE FUNCTION', 'ALTER FUNCTION'
    , 'CREATE TRIGGER'
    , 'CREATE TYPE', 'ALTER TYPE'
    , 'CREATE RULE'
    , 'COMMENT'
    )
    -- don't notify in case of CREATE TEMP table or other objects created on pg_temp
    AND cmd.schema_name is distinct from 'pg_temp'
    THEN
      NOTIFY pgrst, 'reload schema';
    END IF;
  END LOOP;
END; $function$;

CREATE OR REPLACE FUNCTION extensions.pgrst_drop_watch()
RETURNS event_trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  obj record;
BEGIN
  FOR obj IN SELECT * FROM pg_event_trigger_dropped_objects()
  LOOP
    IF obj.object_type IN (
      'schema'
    , 'table'
    , 'foreign table'
    , 'view'
    , 'materialized view'
    , 'function'
    , 'trigger'
    , 'type'
    , 'rule'
    )
    AND obj.is_temporary IS false -- no pg_temp objects
    THEN
      NOTIFY pgrst, 'reload schema';
    END IF;
  END LOOP;
END; $function$;

-- Let a running PostgREST pick up the restored schema now.
NOTIFY pgrst, 'reload schema';

-- >>> rds-allowance: PostgREST DDL-watch event triggers
DO $event_triggers$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'pgrst_ddl_watch') THEN
    CREATE EVENT TRIGGER pgrst_ddl_watch ON ddl_command_end EXECUTE FUNCTION extensions.pgrst_ddl_watch();
  ELSIF (SELECT evtenabled FROM pg_event_trigger WHERE evtname = 'pgrst_ddl_watch') = 'D' THEN
    ALTER EVENT TRIGGER pgrst_ddl_watch ENABLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'pgrst_drop_watch') THEN
    CREATE EVENT TRIGGER pgrst_drop_watch ON sql_drop EXECUTE FUNCTION extensions.pgrst_drop_watch();
  ELSIF (SELECT evtenabled FROM pg_event_trigger WHERE evtname = 'pgrst_drop_watch') = 'D' THEN
    ALTER EVENT TRIGGER pgrst_drop_watch ENABLE;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE EXCEPTION USING
    ERRCODE = 'insufficient_privilege',
    MESSAGE = format('sb12-aurora-compat: creating the PostgREST DDL-watch event triggers was refused (%s)', SQLERRM),
    HINT = 'Everything else in 02-post-restore.sql is applied. Without the DDL watch, run '
        || 'NOTIFY pgrst, ''reload schema'' after every migration (or restart the bridge).';
END
$event_triggers$;
-- <<< rds-allowance
