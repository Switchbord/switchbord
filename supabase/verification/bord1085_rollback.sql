-- BORD-1085 ROLLBACK. NOT APPLIED. Not a migration (it lives outside supabase/migrations on
-- purpose). Use only if a browser path is proven to depend on a revoked grant, with owner
-- sign-off: sections 1 and 2 reopen PLT-01 (cross-tenant secret reads) and section 3 reopens
-- DB-06 (member/anon writes to ops tables). Prefer re-granting the single privilege the broken
-- path needs. Restores the pre-BORD-1085 state as replayed from the migrations; compare with
-- the INFO rows of a verification run taken BEFORE the apply and drop lines that differ.

begin;
set local lock_timeout = '5s';

-- 1. public wrappers: previous ACL = PUBLIC + anon + authenticated + service_role
grant execute on function public.sb_read_workspace_secret(uuid, text) to public, anon, authenticated;
grant execute on function public.sb_resolve_workspace_by_verify_token(text) to public, anon, authenticated;
alter function public.sb_read_workspace_secret(uuid, text) set search_path = app_private, vault, public;
alter function public.sb_resolve_workspace_by_verify_token(text) set search_path = app_private, vault, public;

-- 2. prod-only app_private functions: previous ACL assumed default (PUBLIC EXECUTE).
--    Reset search_path only if the pre-apply verification showed it unpinned.
grant execute on function app_private.read_workspace_secret(uuid, text) to public;
grant execute on function app_private.resolve_workspace_by_verify_token(text) to public;
-- alter function app_private.read_workspace_secret(uuid, text) reset search_path;
-- alter function app_private.resolve_workspace_by_verify_token(text) reset search_path;

-- 3. ops/queue/log tables: previous grants = Supabase default ALL for anon and authenticated
grant all on table
  public.outbox_jobs, public.webhook_events, public.responder_runs, public.messages,
  public.audit_logs, public.consent_events, public.usage_stats
  to anon, authenticated;

-- 3b. SECURITY DEFINER writers that were client-executable before BORD-1085 (previous ACL =
--     default PUBLIC EXECUTE + Supabase anon/authenticated). The other six writers were already
--     service_role-only through their own migrations; leave them. The explicit service_role
--     grant is harmless and stays.
grant execute on function public.claim_next_outbox_job(uuid, text[], text[]) to public, anon, authenticated;
grant execute on function public.release_stuck_outbox_jobs(interval) to public, anon, authenticated;
grant execute on function public.increment_usage_stat(uuid, date, text, bigint) to public, anon, authenticated;

-- 4. The four "Service role can ..." policies are NOT reverted: production already had them
--    on service_role (2026-11-15) before BORD-1085, and TO PUBLIC means cross-tenant reads.

commit;

-- Afterwards mark the ledger: supabase migration repair 20261116213000 --status reverted
-- Not drift-safe: every statement fails if its object is absent (fine on production).
