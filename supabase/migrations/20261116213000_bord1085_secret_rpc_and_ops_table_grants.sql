-- BORD-1085 (P0): close two privilege holes found by the v1 architecture review.
--
-- PLT-01  public.sb_read_workspace_secret(uuid, text) is SECURITY DEFINER, decrypts any
--         workspace's Vault secret, checks nothing about the caller, and migration
--         20260421000001 granted it to `authenticated` (on top of PostgreSQL's default
--         PUBLIC EXECUTE and Supabase's default anon/authenticated function grants). Any
--         signed-in user could read any workspace's Meta token or AI key through
--         PostgREST /rpc. public.sb_resolve_workspace_by_verify_token(text) has the same
--         shape. Their app_private.* implementations exist in production but in no migration.
-- DB-06   outbox_jobs, webhook_events and messages have `FOR ALL TO authenticated` policies
--         and no migration revokes Supabase's default table grants, so a member JWT can
--         insert or rewrite queue jobs, webhook rows and messages of its workspace through
--         PostgREST. audit_logs, consent_events, usage_stats and responder_runs carry the same
--         default anon/authenticated DML grants.
--
-- Grant model after this migration
--   * Secret-reading functions: EXECUTE only for service_role and the owner. Every caller is
--     server code using createAdminClient() (service role). No browser or user-scoped client
--     calls them; packages/database/src/adapters/__tests__/bord1085-security-grants-migration.test.ts
--     asserts that statically.
--   * Ops/queue/log tables: anon keeps no privilege at all; authenticated keeps no
--     INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER (or MAINTAIN on PG17+). authenticated
--     keeps SELECT only on tables with a member-scoped read policy (messages, audit_logs,
--     consent_events, usage_stats); outbox_jobs, webhook_events and responder_runs become
--     server-only. No browser path reads any of these tables directly.
--   * service_role and owner privileges are captured first and asserted unchanged at the end.
--     Any difference raises an exception, so the whole transaction rolls back.
--   * No in-function role check is added. The repo pattern for privileged RPCs is
--     REVOKE ... FROM public, anon, authenticated plus GRANT ... TO service_role
--     (accept_workspace_invite, accept_message_draft_for_dispatch, apply_consent_override).
--     Redefining the wrapper bodies would also risk clobbering production drift.
--
-- Drift-safe (DB-09): every object is looked up in the catalog first and skipped with a
-- NOTICE when absent. Idempotent: a second run changes nothing. No table is scanned or
-- rewritten; GRANT/REVOKE and ALTER FUNCTION only update catalog rows. ALTER POLICY takes an
-- ACCESS EXCLUSIVE table lock, so it only runs where one of the four "Service role can ..."
-- policies still applies to PUBLIC. Production was fixed out of band on 2026-11-15, so there
-- it is skipped; this migration versions that fix for every other environment.
--
-- Verify after applying (read-only):  supabase/verification/bord1085_security_grants.sql
-- Rollback statements (not applied):   supabase/verification/README.md

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local search_path = pg_catalog, public;

do $bord1085$
declare
  -- pinned search_path for the secret functions: today's effective path, pg_temp moved last
  c_search_path constant text := 'app_private, vault, public, pg_temp';

  v_clients     text[];  -- client roles that exist: anon, authenticated
  v_grantees    text;    -- 'public, anon, authenticated'
  v_trusted     text[];  -- principals whose EXECUTE must survive: service_role, postgres, wrapper owners
  v_write_privs text := 'insert, update, delete, truncate, references, trigger';
  v_write_check text[] := array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
  v_has_service boolean;
  v_service_oid oid;
  v_obj         text;
  v_role        text;
  v_priv        text;
  v_before      jsonb := '{}'::jsonb;
  v_after       jsonb := '{}'::jsonb;
  f             record;
  t             record;
  pol           record;
begin
  select coalesce(array_agg(rolname::text order by rolname), '{}')
    into v_clients
    from pg_roles
   where rolname in ('anon', 'authenticated');
  v_grantees := array_to_string(array['public'] || v_clients, ', ');

  select oid into v_service_oid from pg_roles where rolname = 'service_role';
  v_has_service := v_service_oid is not null;

  if current_setting('server_version_num')::int >= 170000 then
    v_write_privs := v_write_privs || ', maintain';
    v_write_check := v_write_check || 'MAINTAIN';
  end if;

  -- The grants below are meaningless if a client role can act as a privileged role.
  foreach v_role in array v_clients loop
    if exists (select 1 from pg_roles where rolname = v_role and (rolsuper or rolbypassrls))
       or (v_has_service and pg_has_role(v_role::name, 'service_role', 'MEMBER')) then
      raise exception 'BORD-1085: role % is superuser, BYPASSRLS or a member of service_role; nothing changed', v_role;
    end if;
  end loop;

  -- Principals whose EXECUTE on the secret functions must be preserved.
  v_trusted := array(
    select distinct r.rolname::text
      from pg_roles r
     where r.rolname in ('service_role', 'postgres')
        or r.oid in (
             select p.proowner
               from pg_proc p
               join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.proname in ('sb_read_workspace_secret', 'sb_resolve_workspace_by_verify_token')
           )
  );

  -- ---------------------------------------------------------------------------------------
  -- 1. Secret-reading functions (PLT-01)
  -- ---------------------------------------------------------------------------------------
  for f in
    select s.nsp, s.fn, s.args, s.is_wrapper, p.oid, p.proowner, p.proconfig
      from (values
        ('public',      'sb_read_workspace_secret',             'uuid, text', true),
        ('public',      'sb_resolve_workspace_by_verify_token', 'text',       true),
        ('app_private', 'read_workspace_secret',                'uuid, text', false),
        ('app_private', 'resolve_workspace_by_verify_token',    'text',       false)
      ) as s (nsp, fn, args, is_wrapper)
      left join pg_namespace n on n.nspname = s.nsp
      left join pg_proc p
        on p.pronamespace = n.oid
       and p.proname = s.fn
       and oidvectortypes(p.proargtypes) = s.args
     order by s.is_wrapper desc, s.fn
  loop
    v_obj := format('%I.%I(%s)', f.nsp, f.fn, f.args);

    if f.oid is null then
      raise notice 'BORD-1085: function % not present; skipped', v_obj;
      continue;
    end if;

    if not pg_has_role(current_user, f.proowner, 'MEMBER') then
      if f.is_wrapper then
        raise exception 'BORD-1085: % is owned by %, which % cannot act for; nothing changed',
          v_obj, f.proowner::regrole, current_user;
      end if;
      raise warning 'BORD-1085: % is owned by %, which % cannot act for; left unchanged (see verification)',
        v_obj, f.proowner::regrole, current_user;
      continue;
    end if;

    -- capture trusted EXECUTE before touching the ACL
    foreach v_role in array v_trusted loop
      v_before := v_before || jsonb_build_object(
        v_obj || ' ' || v_role, has_function_privilege(v_role::name, f.oid, 'EXECUTE'));
    end loop;

    execute format('revoke execute on function %s from %s', v_obj, v_grantees);

    -- re-grant explicitly to any trusted principal that only had EXECUTE through PUBLIC
    foreach v_role in array v_trusted loop
      if (v_before ->> (v_obj || ' ' || v_role))::boolean
         and not has_function_privilege(v_role::name, f.oid, 'EXECUTE') then
        execute format('grant execute on function %s to %I', v_obj, v_role);
      end if;
    end loop;

    -- pin search_path: wrappers always (their bodies are schema-qualified); inner functions
    -- only when unpinned, to the exact path they inherit from the wrapper today
    if f.is_wrapper then
      if not (coalesce(f.proconfig, '{}') @> array['search_path=' || c_search_path]) then
        execute format('alter function %s set search_path = %s', v_obj, c_search_path);
      end if;
    elsif not exists (
      select 1 from unnest(coalesce(f.proconfig, '{}')) as cfg where cfg like 'search_path=%'
    ) then
      execute format('alter function %s set search_path = %s', v_obj, c_search_path);
    end if;

    -- postconditions
    if exists (
      select 1
        from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       where p.oid = f.oid and a.grantee = 0
    ) then
      raise exception 'BORD-1085: PUBLIC still has EXECUTE on %', v_obj;
    end if;
    foreach v_role in array v_clients loop
      if has_function_privilege(v_role::name, f.oid, 'EXECUTE') then
        raise exception 'BORD-1085: % still has EXECUTE on %', v_role, v_obj;
      end if;
    end loop;
    foreach v_role in array v_trusted loop
      v_after := v_after || jsonb_build_object(
        v_obj || ' ' || v_role, has_function_privilege(v_role::name, f.oid, 'EXECUTE'));
    end loop;
  end loop;

  -- ---------------------------------------------------------------------------------------
  -- 2. Ops/queue/log tables (DB-06)
  -- ---------------------------------------------------------------------------------------
  for t in
    select s.tbl, s.keep_authenticated_select, c.oid, c.relowner
      from (values
        ('outbox_jobs',    false),
        ('webhook_events', false),
        ('responder_runs', false),
        ('messages',       true),
        ('audit_logs',     true),
        ('consent_events', true),
        ('usage_stats',    true)
      ) as s (tbl, keep_authenticated_select)
      left join pg_class c
        on c.relname = s.tbl
       and c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
     order by s.tbl
  loop
    v_obj := format('public.%I', t.tbl);

    if t.oid is null then
      raise notice 'BORD-1085: table % not present; skipped', v_obj;
      continue;
    end if;

    if not pg_has_role(current_user, t.relowner, 'MEMBER') then
      raise exception 'BORD-1085: % is owned by %, which % cannot act for; nothing changed',
        v_obj, t.relowner::regrole, current_user;
    end if;

    if v_has_service then
      foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
        v_before := v_before || jsonb_build_object(
          v_obj || ' service_role ' || v_priv, has_table_privilege('service_role', t.oid, v_priv));
      end loop;
    end if;

    -- table-level REVOKE also removes the matching column-level grants
    execute format('revoke %s on table %s from %s', v_write_privs, v_obj, v_grantees);
    execute format('revoke select on table %s from public', v_obj);
    if 'anon' = any (v_clients) then
      execute format('revoke all on table %s from anon', v_obj);
    end if;
    if not t.keep_authenticated_select and 'authenticated' = any (v_clients) then
      execute format('revoke select on table %s from authenticated', v_obj);
    end if;

    -- postconditions
    foreach v_role in array v_clients loop
      foreach v_priv in array v_write_check loop
        if has_table_privilege(v_role::name, t.oid, v_priv) then
          raise exception 'BORD-1085: % still has % on %', v_role, v_priv, v_obj;
        end if;
      end loop;
      foreach v_priv in array array['INSERT', 'UPDATE', 'REFERENCES'] loop
        if has_any_column_privilege(v_role::name, t.oid, v_priv) then
          raise exception 'BORD-1085: % still has column-level % on %', v_role, v_priv, v_obj;
        end if;
      end loop;
      if (v_role = 'anon' or not t.keep_authenticated_select)
         and has_any_column_privilege(v_role::name, t.oid, 'SELECT') then
        raise exception 'BORD-1085: % still has SELECT on %', v_role, v_obj;
      end if;
    end loop;

    if v_has_service then
      foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
        v_after := v_after || jsonb_build_object(
          v_obj || ' service_role ' || v_priv, has_table_privilege('service_role', t.oid, v_priv));
      end loop;
    end if;
  end loop;

  -- ---------------------------------------------------------------------------------------
  -- 3. "Service role can ..." policies that apply to PUBLIC (version the 2026-11-15 prod fix)
  --    In a migration-replayed database these FOR ALL USING (true) policies let any client
  --    role read every workspace's rows once it holds SELECT.
  -- ---------------------------------------------------------------------------------------
  if v_has_service then
    for pol in
      select s.tbl, s.policy_name, p.polroles
        from (values
          ('audit_logs',     'Service role can insert audit logs'),
          ('audit_logs',     'Service role can manage audit logs'),
          ('consent_events', 'Service role can manage consent events'),
          ('usage_stats',    'Service role can manage usage stats')
        ) as s (tbl, policy_name)
        join pg_class c on c.relname = s.tbl and c.relnamespace = 'public'::regnamespace
        join pg_policy p on p.polrelid = c.oid and p.polname = s.policy_name
       order by s.tbl, s.policy_name
    loop
      if pol.polroles = array[0::oid] then
        execute format('alter policy %I on public.%I to service_role', pol.policy_name, pol.tbl);
      elsif pol.polroles <> array[v_service_oid] then
        raise notice 'BORD-1085: policy "%" on public.% has unexpected roles %; left unchanged',
          pol.policy_name, pol.tbl, pol.polroles;
      end if;
    end loop;
  end if;

  if v_after is distinct from v_before then
    raise exception 'BORD-1085: trusted-role privileges changed (before %, after %); rolled back',
      v_before, v_after;
  end if;
end;
$bord1085$;

commit;
