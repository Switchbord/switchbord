-- BORD-1107 (A2) Aurora auth compat, step 1 of 5: roles (cluster-wide).
--
-- Run as the Aurora master `postgres` (NOSUPERUSER CREATEROLE CREATEDB, member of rds_superuser),
-- BEFORE pg_restore, in any database of the cluster (roles are cluster-wide):
--   psql -X -v ON_ERROR_STOP=1 -d postgres -f 00-roles.sql
-- Idempotent: a re-run converges existing roles, including the NOLOGIN stubs of the 2026-11-16
-- rehearsal, to the state below. No passwords here: set-authenticator-password.sh sets authenticator's.
--
-- Target state = production Supabase as measured on 2026-11-16 (read-only role snapshot), minus
-- `session_preload_libraries=safeupdate` on authenticator: safeupdate is not available on Aurora, and the
-- bridge proxy emulates it (BORD-1108).
--   anon           NOLOGIN INHERIT  statement_timeout=3s  idle_in_transaction_session_timeout=8s
--   authenticated  NOLOGIN INHERIT  statement_timeout=8s  idle_in_transaction_session_timeout=15s
--   service_role   NOLOGIN INHERIT  BYPASSRLS  statement_timeout=60s  idle_in_transaction_session_timeout=30s
--                                   lock_timeout=15s
--   authenticator  LOGIN NOINHERIT  statement_timeout=8s  lock_timeout=8s
--                  member of exactly anon, authenticated, service_role (INHERIT FALSE, SET TRUE)
--   postgres       search_path="\$user", public, extensions  (byte for byte as measured: Supabase's value
--                  carries the backslash, so "$user" never expands; the effective path is public, extensions)
--
-- The last statement, ALTER ROLE service_role BYPASSRLS, needs an RDS allowance (the master has no
-- BYPASSRLS itself). If Aurora refuses it, this file stops there with a clear error after everything else
-- has been applied; then use 03-service-role-policies.sql after the restore (see README.md).

\set ON_ERROR_STOP 1
SET client_min_messages = warning;

DO $guard$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'sb12-aurora-compat: run 00-roles.sql as the Aurora master role postgres (current_user = %)', current_user;
  END IF;
END
$guard$;

-- 1. API roles that PostgREST switches to (SET ROLE <JWT role claim>), and authenticator.
DO $roles$
DECLARE
  r text;
  rec record;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN INHERIT', r);
    END IF;
    SELECT * INTO rec FROM pg_roles WHERE rolname = r;
    IF rec.rolsuper OR rec.rolreplication THEN
      RAISE EXCEPTION 'sb12-aurora-compat: role % has SUPERUSER or REPLICATION; remove it first', r;
    END IF;
    IF r <> 'service_role' AND rec.rolbypassrls THEN
      RAISE EXCEPTION 'sb12-aurora-compat: role % has BYPASSRLS; only service_role may have it', r;
    END IF;
    IF rec.rolcanlogin OR NOT rec.rolinherit OR rec.rolcreaterole OR rec.rolcreatedb THEN
      EXECUTE format('ALTER ROLE %I NOLOGIN INHERIT NOCREATEROLE NOCREATEDB', r);
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    CREATE ROLE authenticator LOGIN NOINHERIT;
  END IF;
  SELECT * INTO rec FROM pg_roles WHERE rolname = 'authenticator';
  IF rec.rolsuper OR rec.rolreplication OR rec.rolbypassrls THEN
    RAISE EXCEPTION 'sb12-aurora-compat: authenticator has SUPERUSER, REPLICATION or BYPASSRLS; remove it first';
  END IF;
  IF NOT rec.rolcanlogin OR rec.rolinherit OR rec.rolcreaterole OR rec.rolcreatedb THEN
    ALTER ROLE authenticator LOGIN NOINHERIT NOCREATEROLE NOCREATEDB;
  END IF;
END
$roles$;

-- 2. Supabase platform roles that the dump's GRANT/ACL entries name. NOLOGIN stubs only: no memberships,
--    no attributes, nobody can log in as them. switchbord_vault_reader is production-only (2026-11-16
--    snapshot); on Aurora it is a stub too, and it is NOT a member of service_role as it is on Supabase.
DO $stubs$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY[
    'supabase_admin', 'supabase_auth_admin', 'supabase_storage_admin', 'supabase_realtime_admin',
    'supabase_replication_admin', 'supabase_read_only_user', 'supabase_etl_admin', 'supabase_functions_admin',
    'supabase_privileged_role', 'dashboard_user', 'pgbouncer', 'cli_login_postgres', 'switchbord_vault_reader'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT', r);
    ELSIF (SELECT rolcanlogin FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('ALTER ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END
$stubs$;

-- 3. Memberships. authenticator may switch to exactly these three roles and inherits nothing (as Supabase).
GRANT anon TO authenticator WITH INHERIT FALSE, SET TRUE;
GRANT authenticated TO authenticator WITH INHERIT FALSE, SET TRUE;
GRANT service_role TO authenticator WITH INHERIT FALSE, SET TRUE;
-- The master may SET ROLE to them, as Supabase's postgres can (SQL-level RLS checks use it).
GRANT anon, authenticated, service_role, authenticator TO postgres WITH INHERIT TRUE, SET TRUE;

-- 4. Role settings, exactly as measured (settings not listed are removed). PostgREST applies the settings
--    of the impersonated role per transaction, so these are the per-request timeouts.
DO $settings$
DECLARE
  want jsonb := '{
    "anon":          ["statement_timeout=3s", "idle_in_transaction_session_timeout=8s"],
    "authenticated": ["statement_timeout=8s", "idle_in_transaction_session_timeout=15s"],
    "service_role":  ["statement_timeout=60s", "idle_in_transaction_session_timeout=30s", "lock_timeout=15s"],
    "authenticator": ["statement_timeout=8s", "lock_timeout=8s"]
  }';
  r text;
  kv text;
  k text;
  have text[];
BEGIN
  FOR r IN SELECT jsonb_object_keys(want) LOOP
    SELECT coalesce(s.setconfig, '{}') INTO have
      FROM pg_roles ro
      LEFT JOIN pg_db_role_setting s ON s.setrole = ro.oid AND s.setdatabase = 0
     WHERE ro.rolname = r;
    FOREACH kv IN ARRAY have LOOP
      k := split_part(kv, '=', 1);
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(want -> r) w WHERE split_part(w, '=', 1) = k) THEN
        EXECUTE format('ALTER ROLE %I RESET %I', r, k);
      END IF;
    END LOOP;
    FOR kv IN SELECT jsonb_array_elements_text(want -> r) LOOP
      IF NOT (kv = ANY (have)) THEN
        k := split_part(kv, '=', 1);
        EXECUTE format('ALTER ROLE %I SET %I = %L', r, k, substr(kv, length(k) + 2));
      END IF;
    END LOOP;
  END LOOP;
END
$settings$;

DO $search_path$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_db_role_setting s
     WHERE s.setrole = 'postgres'::regrole AND s.setdatabase = 0
       AND 'search_path="\$user", public, extensions' = ANY (s.setconfig)
  ) THEN
    ALTER ROLE postgres SET search_path = "\$user", public, extensions;
  END IF;
END
$search_path$;

-- 5. service_role BYPASSRLS (as Supabase). Kept last and separate: it needs an RDS allowance.
-- >>> rds-allowance: service_role BYPASSRLS
DO $bypassrls$
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role') THEN
    ALTER ROLE service_role BYPASSRLS;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE EXCEPTION USING
    ERRCODE = 'insufficient_privilege',
    MESSAGE = format('sb12-aurora-compat: ALTER ROLE service_role BYPASSRLS was refused (%s)', SQLERRM),
    HINT = 'Everything else in 00-roles.sql is applied. Run this statement in a session that has the RDS '
        || 'allowance, or apply 03-service-role-policies.sql after the restore and run verify.sql with '
        || '-v service_role_rls=policies.';
END
$bypassrls$;
-- <<< rds-allowance
