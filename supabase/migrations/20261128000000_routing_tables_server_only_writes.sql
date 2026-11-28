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
-- NOTICE, and a second run changes nothing. DROP/CREATE POLICY takes a short
-- ACCESS EXCLUSIVE lock on the table; lock_timeout keeps it from queueing
-- behind long transactions (re-run if it times out).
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

begin;

set local lock_timeout = '5s';

do $$
declare
  t record;
  v_obj text;
  v_privs text := 'insert, update, delete, truncate, references, trigger';
begin
  if current_setting('server_version_num')::int >= 170000 then
    v_privs := v_privs || ', maintain';
  end if;

  for t in
    select s.tbl, s.write_policy, s.read_policy, c.oid
      from (values
        ('channels', 'channels workspace access', 'channels workspace read'),
        ('whatsapp_provider_accounts',
         'whatsapp_provider_accounts workspace access',
         'whatsapp_provider_accounts workspace read'),
        ('phone_number_routing', null, null)
      ) as s (tbl, write_policy, read_policy)
      left join pg_class c
        on c.relname = s.tbl
       and c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
     order by s.tbl
  loop
    v_obj := format('public.%I', t.tbl);

    if t.oid is null then
      raise notice 'routing write lockdown: table % not present; skipped', v_obj;
      continue;
    end if;

    if t.write_policy is not null then
      if exists (
        select 1 from pg_policies
         where schemaname = 'public'
           and tablename = t.tbl
           and policyname = t.write_policy
      ) then
        execute format('drop policy %I on %s', t.write_policy, v_obj);
      end if;
      if not exists (
        select 1 from pg_policies
         where schemaname = 'public'
           and tablename = t.tbl
           and policyname = t.read_policy
      ) then
        execute format(
          'create policy %I on %s for select to authenticated using (app.has_workspace_access(workspace_id))',
          t.read_policy,
          v_obj
        );
      end if;
    end if;

    -- table-level REVOKE also removes the matching column-level grants
    execute format('revoke %s on table %s from public, anon, authenticated', v_privs, v_obj);
    execute format('revoke all on table %s from anon', v_obj);
  end loop;
end $$;

commit;
