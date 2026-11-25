-- BORD-1107 (A2) Aurora auth compat, step 2 of 5: the auth.* functions the RLS policies call.
--
-- Run as the Aurora master `postgres` in the TARGET database, BEFORE pg_restore (the dump's 55 policies
-- on auth.uid() fail to restore without it; filter_toc.py then skips the dump's own copies):
--   psql -X -v ON_ERROR_STOP=1 -d <target db> -f 01-auth-shim.sql
-- Idempotent (CREATE SCHEMA IF NOT EXISTS, CREATE OR REPLACE, GRANT).
--
-- The bodies are GoTrue's (supabase/auth) final definitions, byte for byte:
--   uid(), role(), email(): migration 20220224000811_update_auth_functions
--   jwt() and the three comments: migration 20220531120530_add_auth_jwt_function
-- (from public.ecr.aws/supabase/gotrue:v2.188.1, /usr/local/etc/auth/migrations; no later migration
-- redefines them). Production runs GoTrue, so these are the bodies production has: its dump lists
-- FUNCTION auth jwt() and COMMENT entries on uid/role/email only. They read the legacy per-claim GUC
-- first (request.jwt.claim.<name>), then the request.jwt.claims JSON that PostgREST v14 sets per
-- transaction (contract C1: sub = auth.users.id).
--
-- Differences from Supabase, on purpose:
--   * owner is the master `postgres` (Supabase: supabase_auth_admin). The functions are SECURITY INVOKER
--     and only read settings, so the owner does not change what they return.
--   * EXECUTE is granted to anon, authenticated, service_role explicitly. On Supabase they get it through
--     PUBLIC (the default, kept here too), so the effective privileges are the same.

\set ON_ERROR_STOP 1
SET client_min_messages = warning;

DO $guard$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'sb12-aurora-compat: run 01-auth-shim.sql as the Aurora master role postgres (current_user = %)', current_user;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    RAISE EXCEPTION 'sb12-aurora-compat: run 00-roles.sql first (anon/authenticated/service_role missing)';
  END IF;
END
$guard$;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql STABLE
AS $$
  select 
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

CREATE OR REPLACE FUNCTION auth.role()
RETURNS text
LANGUAGE sql STABLE
AS $$
  select 
  coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

CREATE OR REPLACE FUNCTION auth.email()
RETURNS text
LANGUAGE sql STABLE
AS $$
  select 
  coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

CREATE OR REPLACE FUNCTION auth.jwt()
RETURNS jsonb
LANGUAGE sql STABLE
AS $$
  select 
    coalesce(
        nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')
    )::jsonb
$$;

COMMENT ON FUNCTION auth.uid() IS 'Deprecated. Use auth.jwt() -> ''sub'' instead.';

COMMENT ON FUNCTION auth.role() IS 'Deprecated. Use auth.jwt() -> ''role'' instead.';

COMMENT ON FUNCTION auth.email() IS 'Deprecated. Use auth.jwt() -> ''email'' instead.';

GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.email(), auth.jwt() TO anon, authenticated, service_role;
