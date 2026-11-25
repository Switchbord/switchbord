-- BORD-1107 (A2): undo 03-service-role-policies.sql (drops every sb12_service_role_all policy).
-- Run as the Aurora master `postgres` once service_role has BYPASSRLS again:
--   psql -X -v ON_ERROR_STOP=1 -d <target db> -f 03-service-role-policies-revert.sql
-- Idempotent.

\set ON_ERROR_STOP 1
SET client_min_messages = notice;

DO $revert$
DECLARE
  p record;
  dropped int := 0;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'sb12-aurora-compat: run 03-service-role-policies-revert.sql as the Aurora master role postgres (current_user = %)', current_user;
  END IF;
  FOR p IN SELECT schemaname, tablename FROM pg_policies WHERE policyname = 'sb12_service_role_all' ORDER BY 1, 2 LOOP
    EXECUTE format('DROP POLICY sb12_service_role_all ON %I.%I', p.schemaname, p.tablename);
    dropped := dropped + 1;
  END LOOP;
  RAISE NOTICE 'sb12-aurora-compat: dropped % service_role fallback policies', dropped;
END
$revert$;
