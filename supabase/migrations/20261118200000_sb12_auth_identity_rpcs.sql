-- BORD-1112 (AUTH wave 3, ADR impl/adr/auth.md §3.7, PR D): identity RPCs behind the
-- Cognito identity endpoint (POST /api/internal/cognito/identity in apps/app, called by the
-- Cognito triggers with an HMAC signature).
--
-- Needed on Aurora: DATA applies this file after the restore. It reads and writes auth.users
-- with the GoTrue columns, and no GoTrue runs there. Harmless on Supabase: it adds three new
-- functions and changes nothing else. Nothing calls them until AUTH_BACKEND=cognito and
-- COGNITO_IDENTITY_HMAC_SECRET are set on the app.
--
-- service_role only. PostgreSQL grants EXECUTE on a new function to PUBLIC, and Supabase's
-- default privileges grant it to anon and authenticated as well. sb12_auth_user_by_email
-- returns the bcrypt hash, so a missing revoke would leak password hashes through
-- /rest/v1/rpc. Every function is revoked from public, anon and authenticated and granted to
-- service_role; the DO block at the end aborts the transaction if that does not hold.
-- packages/database/pg-tests/auth-identity.pg-test.ts proves the denial through the real
-- PostgREST.
--
-- Functions (security definer, search_path = '', every table reference schema-qualified):
--   sb12_auth_user_by_email(p_email) -> 0 or 1 row: the non-SSO user whose email matches
--     case-insensitively (id, encrypted_password, email_confirmed_at, raw_user_meta_data,
--     banned_until, deleted_at). Two case-variant matches raise (fail closed). The caller
--     decides eligibility (bcrypt hash, confirmed, not banned, not deleted).
--   sb12_auth_provision_user(p_id, p_email, p_meta) -> 'created' | 'exists' | 'conflict'.
--     Idempotent insert of a Cognito-native user (post-confirmation). No password; email
--     lower-cased; email_confirmed_at = now(); aud and role 'authenticated';
--     raw_app_meta_data {"provider":"email","providers":["email"]}; raw_user_meta_data keeps
--     only the string keys first_name, last_name and full_name of p_meta. The id is the
--     identity (the Cognito custom:uid claim): 'exists' means the id is already present with
--     the same email (case-insensitive) on a non-SSO row, and nothing is updated; 'conflict'
--     means the id is present with another email (or on an SSO row), or the email belongs
--     to another id. The same rules apply after a unique_violation (concurrent insert).
--     The token columns are written as '' and instance_id as the nil UUID, as GoTrue writes
--     them, so a rollback to GoTrue can still read the row. confirmed_at is not written (it is
--     a generated column in GoTrue's schema).
--   sb12_auth_user_profile(p_id) -> 0 or 1 row (id, email, raw_user_meta_data,
--     email_confirmed_at, created_at), never the hash. Any row with that id (SSO,
--     unconfirmed, deleted). The identity endpoint's signup-check uses it to reject a uid
--     that already exists; DATA uses it to swap auth.admin.getUserById.
--
-- plpgsql so that the bodies are resolved at call time (the harness image's auth.users lacks
-- the newer GoTrue columns until the pg suite aligns it). Rollback: drop the three functions;
-- nothing depends on them.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function public.sb12_auth_user_by_email(p_email text)
returns table (
  id uuid,
  encrypted_password text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb,
  banned_until timestamptz,
  deleted_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_matches integer;
begin
  if v_email = '' then
    return;
  end if;

  select count(*) into v_matches
  from auth.users u
  where lower(u.email) = v_email
    and coalesce(u.is_sso_user, false) = false;

  if v_matches > 1 then
    raise exception 'sb12_auth_user_by_email: ambiguous email' using errcode = 'P0001';
  end if;

  return query
    select u.id, u.encrypted_password::text, u.email_confirmed_at, u.raw_user_meta_data,
           u.banned_until, u.deleted_at
    from auth.users u
    where lower(u.email) = v_email
      and coalesce(u.is_sso_user, false) = false;
end;
$$;

create or replace function public.sb12_auth_provision_user(p_id uuid, p_email text, p_meta jsonb)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_meta jsonb;
  v_existing text;
begin
  if p_id is null or v_email = '' or position('@' in v_email) = 0 then
    raise exception 'sb12_auth_provision_user: invalid input' using errcode = '22023';
  end if;

  -- The id is the identity (it becomes the Cognito custom:uid claim). An existing id is
  -- 'exists' only for the same email on a non-SSO row; any other row with that id is a
  -- 'conflict', so a sign-up that claims an existing uid never gets that user's tokens.
  select case when lower(u.email) = v_email and not coalesce(u.is_sso_user, false)
              then 'exists' else 'conflict' end
    into v_existing
  from auth.users u
  where u.id = p_id;
  if found then
    return v_existing;
  end if;
  if exists (
    select 1 from auth.users u
    where lower(u.email) = v_email and coalesce(u.is_sso_user, false) = false
  ) then
    return 'conflict';
  end if;

  v_meta := jsonb_strip_nulls(jsonb_build_object(
    'first_name', case when jsonb_typeof(p_meta -> 'first_name') = 'string' then p_meta ->> 'first_name' end,
    'last_name', case when jsonb_typeof(p_meta -> 'last_name') = 'string' then p_meta ->> 'last_name' end,
    'full_name', case when jsonb_typeof(p_meta -> 'full_name') = 'string' then p_meta ->> 'full_name' end
  ));

  begin
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', p_id, 'authenticated', 'authenticated', v_email,
      '', now(),
      '{"provider":"email","providers":["email"]}'::jsonb, v_meta, now(), now(),
      '', '', '', ''
    );
  exception when unique_violation then
    -- a concurrent insert won the race: the same id (judged as above) or the same email
    select case when lower(u.email) = v_email and not coalesce(u.is_sso_user, false)
                then 'exists' else 'conflict' end
      into v_existing
    from auth.users u
    where u.id = p_id;
    if found then
      return v_existing;
    end if;
    return 'conflict';
  end;

  return 'created';
end;
$$;

create or replace function public.sb12_auth_user_profile(p_id uuid)
returns table (
  id uuid,
  email text,
  raw_user_meta_data jsonb,
  email_confirmed_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
    select u.id, u.email::text, u.raw_user_meta_data, u.email_confirmed_at, u.created_at
    from auth.users u
    where u.id = p_id;
end;
$$;

comment on function public.sb12_auth_user_by_email(text) is
  'BORD-1112: identity endpoint lookup (returns the bcrypt hash). service_role only.';
comment on function public.sb12_auth_provision_user(uuid, text, jsonb) is
  'BORD-1112: idempotent auth.users insert for a Cognito-native user. service_role only.';
comment on function public.sb12_auth_user_profile(uuid) is
  'BORD-1112: auth.users profile by id, without the hash. service_role only.';

-- Grants: service_role only.
revoke all on function public.sb12_auth_user_by_email(text) from public, anon, authenticated;
revoke all on function public.sb12_auth_provision_user(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.sb12_auth_user_profile(uuid) from public, anon, authenticated;
grant execute on function public.sb12_auth_user_by_email(text) to service_role;
grant execute on function public.sb12_auth_provision_user(uuid, text, jsonb) to service_role;
grant execute on function public.sb12_auth_user_profile(uuid) to service_role;

do $sb12_auth_identity_grants$
declare
  v_fn regprocedure;
begin
  foreach v_fn in array array[
    'public.sb12_auth_user_by_email(text)'::regprocedure,
    'public.sb12_auth_provision_user(uuid, text, jsonb)'::regprocedure,
    'public.sb12_auth_user_profile(uuid)'::regprocedure
  ] loop
    if exists (
      select 1
      from pg_catalog.pg_proc p
      cross join lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
      where p.oid = v_fn and a.grantee = 0 and a.privilege_type = 'EXECUTE'
    ) then
      raise exception 'BORD-1112: PUBLIC can execute %', v_fn;
    end if;
    if pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception 'BORD-1112: a client role can execute %', v_fn;
    end if;
    if not pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE') then
      raise exception 'BORD-1112: service_role cannot execute %', v_fn;
    end if;
  end loop;
end
$sb12_auth_identity_grants$;
-- End of grants.

commit;
