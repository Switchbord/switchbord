-- Phone routing takeover F1 (security review of PR #1669): the tables whose
-- rows decide webhook routing and token selection become server-only for
-- writes.
--
-- 20260322121000_rls.sql gave public.channels a `FOR ALL TO authenticated`
-- policy ("channels workspace access"), and Supabase's default grants give
-- anon/authenticated INSERT/UPDATE/DELETE on every public table. So any member
-- of a workspace (role `agent` included) could, from the browser's Supabase
-- session, `UPDATE channels SET phone_number_id = <a number nobody routes>` on
-- its own channel. The SECURITY DEFINER trigger sync_phone_routing_from_meta_channel
-- (20260711000100) then created an ACTIVE phone_number_routing row for that
-- number in the member's workspace, which takes over its inbound webhooks.
-- Setting waba_id to another tenant's WABA made lookupWorkspaceByWabaId return
-- not_found for that tenant: its template and account-level webhooks failed.
-- whatsapp_provider_accounts (which token a WABA's Graph calls use) had the
-- same `FOR ALL TO authenticated` policy.
--
-- After this migration, for public.channels, public.whatsapp_provider_accounts
-- and public.phone_number_routing:
--   * authenticated keeps SELECT only, through a member-scoped FOR SELECT
--     policy (phone_number_routing already had only a SELECT policy);
--   * anon, authenticated and PUBLIC keep no INSERT, UPDATE, DELETE, TRUNCATE,
--     REFERENCES, TRIGGER (or MAINTAIN on PG17+); anon keeps no privilege.
-- Every writer of these tables is server code using the service-role admin
-- client (createAdminClient); no browser or user-scoped client writes them.
-- The SECURITY DEFINER triggers keep working: they run as their owner.
--
-- NOT APPLIED AUTOMATICALLY. Production migrations are applied manually; the
-- app-side fix in the same PR works with or without this migration, but this
-- migration is what closes direct PostgREST writes.
--
-- Drift-safe and idempotent: a missing table or policy is skipped with a
-- NOTICE, and a second run changes nothing (a partial run is completed by
-- re-running). One short transaction per table: DROP/CREATE POLICY take an
-- ACCESS EXCLUSIVE lock on that table only, and it is released before the
-- next table's transaction waits for its own lock; lock_timeout = 2s makes a
-- transaction give up instead of queueing behind a long one (re-run if it
-- times out).
--
-- Verify after applying (read-only):
--   select table_name, grantee, privilege_type
--     from information_schema.role_table_grants
--    where table_schema = 'public'
--      and table_name in ('channels', 'whatsapp_provider_accounts', 'phone_number_routing')
--      and grantee in ('anon', 'authenticated', 'PUBLIC')
--    order by 1, 2, 3;
--   -- expected: only authenticated SELECT on the three tables
--   select tablename, policyname, cmd, roles
--     from pg_policies
--    where schemaname = 'public'
--      and tablename in ('channels', 'whatsapp_provider_accounts', 'phone_number_routing');
--   -- expected: only SELECT policies for authenticated

-- ── public.channels ──
begin;

set local lock_timeout = '2s';

do $$
declare
  v_tbl constant text := 'channels';
  v_write_policy constant text := 'channels workspace access';
  v_read_policy constant text := 'channels workspace read';
  v_obj text := format('public.%I', v_tbl);
  v_privs text := 'insert, update, delete, truncate, references, trigger';
begin
  if current_setting('server_version_num')::int >= 170000 then
    v_privs := v_privs || ', maintain';
  end if;

  if not exists (
    select 1 from pg_class c
     where c.relname = v_tbl
       and c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
  ) then
    raise notice 'routing write lockdown: table % not present; skipped', v_obj;
    return;
  end if;

  if v_write_policy is not null then
    if exists (
      select 1 from pg_policies
       where schemaname = 'public'
         and tablename = v_tbl
         and policyname = v_write_policy
    ) then
      execute format('drop policy %I on %s', v_write_policy, v_obj);
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = 'public'
         and tablename = v_tbl
         and policyname = v_read_policy
    ) then
      execute format(
        'create policy %I on %s for select to authenticated using (app.has_workspace_access(workspace_id))',
        v_read_policy,
        v_obj
      );
    end if;
  end if;

  -- table-level REVOKE also removes the matching column-level grants
  execute format('revoke %s on table %s from public, anon, authenticated', v_privs, v_obj);
  execute format('revoke all on table %s from anon', v_obj);
end $$;

commit;

-- ── public.whatsapp_provider_accounts ──
begin;

set local lock_timeout = '2s';

do $$
declare
  v_tbl constant text := 'whatsapp_provider_accounts';
  v_write_policy constant text := 'whatsapp_provider_accounts workspace access';
  v_read_policy constant text := 'whatsapp_provider_accounts workspace read';
  v_obj text := format('public.%I', v_tbl);
  v_privs text := 'insert, update, delete, truncate, references, trigger';
begin
  if current_setting('server_version_num')::int >= 170000 then
    v_privs := v_privs || ', maintain';
  end if;

  if not exists (
    select 1 from pg_class c
     where c.relname = v_tbl
       and c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
  ) then
    raise notice 'routing write lockdown: table % not present; skipped', v_obj;
    return;
  end if;

  if v_write_policy is not null then
    if exists (
      select 1 from pg_policies
       where schemaname = 'public'
         and tablename = v_tbl
         and policyname = v_write_policy
    ) then
      execute format('drop policy %I on %s', v_write_policy, v_obj);
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = 'public'
         and tablename = v_tbl
         and policyname = v_read_policy
    ) then
      execute format(
        'create policy %I on %s for select to authenticated using (app.has_workspace_access(workspace_id))',
        v_read_policy,
        v_obj
      );
    end if;
  end if;

  -- table-level REVOKE also removes the matching column-level grants
  execute format('revoke %s on table %s from public, anon, authenticated', v_privs, v_obj);
  execute format('revoke all on table %s from anon', v_obj);
end $$;

commit;

-- ── public.phone_number_routing ──
begin;

set local lock_timeout = '2s';

do $$
declare
  v_tbl constant text := 'phone_number_routing';
  v_write_policy constant text := null;
  v_read_policy constant text := null;
  v_obj text := format('public.%I', v_tbl);
  v_privs text := 'insert, update, delete, truncate, references, trigger';
begin
  if current_setting('server_version_num')::int >= 170000 then
    v_privs := v_privs || ', maintain';
  end if;

  if not exists (
    select 1 from pg_class c
     where c.relname = v_tbl
       and c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
  ) then
    raise notice 'routing write lockdown: table % not present; skipped', v_obj;
    return;
  end if;

  if v_write_policy is not null then
    if exists (
      select 1 from pg_policies
       where schemaname = 'public'
         and tablename = v_tbl
         and policyname = v_write_policy
    ) then
      execute format('drop policy %I on %s', v_write_policy, v_obj);
    end if;
    if not exists (
      select 1 from pg_policies
       where schemaname = 'public'
         and tablename = v_tbl
         and policyname = v_read_policy
    ) then
      execute format(
        'create policy %I on %s for select to authenticated using (app.has_workspace_access(workspace_id))',
        v_read_policy,
        v_obj
      );
    end if;
  end if;

  -- table-level REVOKE also removes the matching column-level grants
  execute format('revoke %s on table %s from public, anon, authenticated', v_privs, v_obj);
  execute format('revoke all on table %s from anon', v_obj);
end $$;

commit;
