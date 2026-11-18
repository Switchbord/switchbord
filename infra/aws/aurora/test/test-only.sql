-- TEST ONLY (BORD-1107): helper objects for the parity harness, created by test/run.sh in BOTH throwaway
-- databases (T1 replay and Aurora simulator) as `postgres`, never in a real database. No GRANTs here on
-- purpose: anon/authenticated/service_role get EXECUTE/ALL through the default privileges of postgres
-- (Supabase's on T1, 02-post-restore.sql's on the simulator), so these objects also prove those defaults.

-- What the shim functions and the per-role settings look like inside a PostgREST request.
CREATE OR REPLACE FUNCTION public.sb12_test_whoami()
RETURNS jsonb
LANGUAGE sql STABLE
AS $$
  SELECT jsonb_build_object(
    'uid', auth.uid(),
    'role', auth.role(),
    'email', auth.email(),
    'jwt_sub', auth.jwt() ->> 'sub',
    'jwt_aud', auth.jwt() ->> 'aud',
    'current_user', current_user,
    'legacy_claim_sub', nullif(current_setting('request.jwt.claim.sub', true), ''),
    'statement_timeout', current_setting('statement_timeout'),
    'idle_in_transaction_session_timeout', current_setting('idle_in_transaction_session_timeout'),
    'lock_timeout', current_setting('lock_timeout'),
    'search_path', current_setting('search_path')
  )
$$;

-- An RPC whose answer depends on auth.uid() through the app's SECURITY DEFINER membership helper
-- (the same helper most RLS policies use).
CREATE OR REPLACE FUNCTION public.sb12_test_has_access(ws uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app.has_workspace_access(ws)
$$;

-- Per-role statement_timeout proof (anon 3 s, authenticated 8 s): SQLSTATE 57014 through PostgREST.
CREATE OR REPLACE FUNCTION public.sb12_test_sleep(seconds double precision)
RETURNS void
LANGUAGE sql
AS $$
  SELECT pg_sleep(seconds)
$$;

-- safeupdate probe: Supabase's authenticator preloads safeupdate, Aurora cannot (the bridge proxy
-- emulates it, BORD-1108). Two rows so an unfiltered DELETE is visible.
CREATE TABLE IF NOT EXISTS public.sb12_test_safeupdate (id int PRIMARY KEY, note text NOT NULL);
DELETE FROM public.sb12_test_safeupdate;
INSERT INTO public.sb12_test_safeupdate VALUES (1, 'one'), (2, 'two');

-- DDL-watch probes must not exist yet.
DROP TABLE IF EXISTS public.sb12_test_ddl_watch_on;
DROP TABLE IF EXISTS public.sb12_test_ddl_watch_off;
