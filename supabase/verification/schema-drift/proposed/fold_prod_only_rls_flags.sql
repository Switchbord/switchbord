-- BORD-1086 (S4) PROPOSAL — not in supabase/migrations on purpose; the controller decides whether
-- to move it there (suggested name: <timestamp>_fold_prod_only_rls_flags.sql).
--
-- Drift DB-09: production has RLS enabled on 5 tables that no migration enables. It was switched
-- on out of band by the prod-only event trigger `ensure_rls` → public.rls_auto_enable() (Supabase
-- "auto-enable RLS for new tables"), which a migration replay, CI or an Aurora build does not have.
-- This folds the resulting state into the chain so a DB built from migrations matches production.
--
-- Safe on production: each ALTER runs only when RLS is still off, so on production (already on)
-- the block executes no DDL and takes no lock. On a fresh database it matches production exactly
-- (the policies on these tables are already identical in both; see the drift report).
-- Rollback: `alter table public.<t> disable row level security;` per table (fresh databases only).
do $$
declare
  t text;
begin
  foreach t in array array[
    'analytics_daily_agent_usage',
    'analytics_daily_message_volume',
    'analytics_daily_token_spend',
    'assignment_rules',
    'broadcast_outbox'
  ] loop
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = t and c.relkind in ('r', 'p') and not c.relrowsecurity
    ) then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
