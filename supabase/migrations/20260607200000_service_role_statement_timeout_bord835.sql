-- BORD-835: bound service_role connections so no single statement or stuck
-- transaction can pin a pooled Postgres connection indefinitely.
--
-- Incident (June 2026): the Supabase connection pool was fully exhausted
-- (ECHECKOUTTIMEOUT on both poolers), surfacing as Cloudflare 522s on every
-- PostgREST path including webhook ingest. The pool was held by wedged
-- backends with no per-statement / idle-in-transaction ceiling.
--
-- The app already bounds the public PostgREST roles:
--   anon            -> statement_timeout=3s
--   authenticated   -> statement_timeout=8s
--   authenticator   -> statement_timeout=8s, lock_timeout=8s
-- but service_role (used by apps/api webhook ingest and apps/worker via
-- createAdminClient) had NO ceiling, so a slow/stuck service-role statement or
-- an abandoned transaction could hold a backend forever.
--
-- This sets conservative ceilings on service_role only. They are deliberately
-- generous relative to authenticated (the worker legitimately runs heavier
-- maintenance queries) but finite, so a pathological statement is killed long
-- before it can starve the pool. We do NOT touch supabase_admin / realtime
-- roles — those are Supabase-managed.
--
-- ALTER ROLE ... SET is transactional and only affects NEW sessions; existing
-- pooled connections pick it up on next checkout/reset. No table rewrite, no
-- lock on user tables, safe to apply online.

ALTER ROLE service_role SET statement_timeout = '60s';
ALTER ROLE service_role SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE service_role SET lock_timeout = '15s';

-- NOTE for operators: one-shot backfill/maintenance scripts that connect with
-- the service-role key now inherit statement_timeout=60s. If a backfill runs a
-- single large set-based statement that legitimately exceeds 60s, chunk the
-- work (per-statement <60s) or, for that session only, run
--   SET statement_timeout = 0;
-- before the long statement. Do NOT raise the role-level ceiling to accommodate
-- backfills — the ceiling is the pool-exhaustion guard.

-- Re-assert the public role ceilings idempotently in case an environment was
-- provisioned without them (fail-closed posture; matches observed production).
ALTER ROLE authenticated SET statement_timeout = '8s';
ALTER ROLE authenticated SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE anon SET statement_timeout = '3s';
ALTER ROLE anon SET idle_in_transaction_session_timeout = '8s';
