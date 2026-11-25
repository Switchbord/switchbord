-- BORD-1113 (A8, contract C4; PLT-13, PLT-01): tenant secrets as KMS envelopes for
-- VAULT_BACKEND=kms. Supabase Vault (pgsodium) does not exist on Aurora, so the kms backend
-- keeps the ciphertext in app tables and reaches them only through the RPCs below.
--
-- Additive and idempotent: new tables, new functions, and one NOT NULL relaxation on the
-- bindings table (KMS-backed secrets have no Vault row). Nothing is dropped or rewritten;
-- the Vault path (VAULT_BACKEND unset/supabase) and its RPCs are untouched. Safe to apply
-- before the code that uses it (the code defaults to the Vault path).
--
-- Envelope (written by packages/database/src/tenant-secrets): KMS GenerateDataKey (AES_256)
-- under the encryption context {purpose: "sb12-tenant-secret", workspace_id, secret_kind},
-- AES-256-GCM with a random 12-byte IV and AAD = the canonical context, 16-byte tag.
-- lookup_sha256 = sha256(verify token), only for meta-verify-token, serves the Meta webhook
-- verify-token -> workspace lookup without decrypting anything.
--
-- RPCs (the PLT-01 lesson): SECURITY DEFINER, search_path = '', EXECUTE revoked from PUBLIC,
-- anon and authenticated and granted to service_role only, AND an in-function
-- auth.role() = 'service_role' check, so a later stray GRANT still cannot open them. The check
-- inlines auth.role()'s body as Supabase Auth (GoTrue) defines it and as the Aurora shim does
-- (legacy request.jwt.claim.role GUC first, then request.jwt.claims ->> 'role'): the Supabase
-- image without GoTrue still ships a body that reads only the legacy GUC, which PostgREST
-- v14 no longer sets, so calling auth.role() would deny service_role there.
-- The read RPC writes one app_private.tenant_secret_reads row per call in the same round
-- trip (the in-process cache in vault-store.ts makes that one row per cache miss).
-- Binary values travel as base64 text.
--
-- Tables: RLS on, no privileges for PUBLIC, anon, authenticated or service_role (only the
-- owner, i.e. these SECURITY DEFINER functions and the migration script, touch them), so a
-- PostgREST caller cannot read the envelopes around the audited read RPC.
-- Audit rows carry no FK: they outlive the workspace (retention is an owner decision).
--
-- Verified on the T1 harness: packages/database/pg-tests/tenant-secrets-kms.pg-test.ts.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create schema if not exists app_private;

-- 1. Bindings: a KMS-backed secret has no Vault secret id (catalog-only change).
alter table app_private.workspace_secret_bindings
  alter column vault_secret_id drop not null;

-- 2. Envelopes: one row per (workspace, kind), tied to its binding row.
create table if not exists app_private.tenant_secret_envelopes (
  workspace_id uuid not null,
  secret_kind text not null,
  kms_key_arn text not null check (char_length(kms_key_arn) between 1 and 2048),
  encrypted_data_key bytea not null check (octet_length(encrypted_data_key) between 1 and 6144),
  iv bytea not null check (octet_length(iv) = 12),
  ciphertext bytea not null check (octet_length(ciphertext) between 1 and 65536),
  auth_tag bytea not null check (octet_length(auth_tag) = 16),
  context_version smallint not null default 1 check (context_version >= 1),
  lookup_sha256 bytea check (octet_length(lookup_sha256) = 32),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  primary key (workspace_id, secret_kind),
  constraint tenant_secret_envelopes_binding_fkey
    foreign key (workspace_id, secret_kind)
    references app_private.workspace_secret_bindings (workspace_id, secret_kind)
    on delete cascade,
  constraint tenant_secret_envelopes_lookup_only_verify_token
    check (lookup_sha256 is null or secret_kind = 'meta-verify-token')
);

create index if not exists tenant_secret_envelopes_lookup_sha256_idx
  on app_private.tenant_secret_envelopes (lookup_sha256)
  where lookup_sha256 is not null;

comment on table app_private.tenant_secret_envelopes is
  'BORD-1113: KMS envelope per workspace secret (VAULT_BACKEND=kms). Ciphertext only; plaintext needs KMS Decrypt with the matching encryption context.';

-- 3. Audit: one row per store read (cache miss), written by sb_tenant_secret_read.
create table if not exists app_private.tenant_secret_reads (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  secret_kind text not null,
  reader text not null check (reader ~ '^(vercel:[A-Za-z0-9._-]{1,64}|worker|script)$'),
  read_at timestamptz not null default timezone('utc', now())
);

create index if not exists tenant_secret_reads_workspace_read_at_idx
  on app_private.tenant_secret_reads (workspace_id, read_at);

comment on table app_private.tenant_secret_reads is
  'BORD-1113: audit of tenant secret store reads (one row per cache miss). reader = vercel:<project> | worker | script; no PII.';

alter table app_private.tenant_secret_envelopes enable row level security;
alter table app_private.tenant_secret_reads enable row level security;

revoke all on table app_private.tenant_secret_envelopes from public, anon, authenticated, service_role;
revoke all on table app_private.tenant_secret_reads from public, anon, authenticated, service_role;
revoke all on sequence app_private.tenant_secret_reads_id_seq from public, anon, authenticated, service_role;

-- 4. RPCs

create or replace function public.sb_tenant_secret_read(
  p_workspace_id uuid,
  p_secret_kind text,
  p_reader text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_envelope app_private.tenant_secret_envelopes%rowtype;
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
              nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
              '') <> 'service_role' then
    raise exception 'tenant_secret_rpc_forbidden: service_role required' using errcode = '42501';
  end if;
  if p_workspace_id is null or p_secret_kind is null then
    raise exception 'tenant_secret_argument_invalid: workspace id and kind are required' using errcode = '22023';
  end if;
  if p_reader is null or p_reader !~ '^(vercel:[A-Za-z0-9._-]{1,64}|worker|script)$' then
    raise exception 'tenant_secret_reader_invalid: reader must be worker, script or vercel:<project>' using errcode = '22023';
  end if;

  insert into app_private.tenant_secret_reads (workspace_id, secret_kind, reader)
  values (p_workspace_id, p_secret_kind, p_reader);

  select e.* into v_envelope
    from app_private.tenant_secret_envelopes e
   where e.workspace_id = p_workspace_id
     and e.secret_kind = p_secret_kind;
  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'kms_key_arn', v_envelope.kms_key_arn,
    'encrypted_data_key', translate(encode(v_envelope.encrypted_data_key, 'base64'), E'\n', ''),
    'iv', translate(encode(v_envelope.iv, 'base64'), E'\n', ''),
    'ciphertext', translate(encode(v_envelope.ciphertext, 'base64'), E'\n', ''),
    'auth_tag', translate(encode(v_envelope.auth_tag, 'base64'), E'\n', ''),
    'context_version', v_envelope.context_version
  );
end;
$$;

create or replace function public.sb_tenant_secret_upsert(
  p_workspace_id uuid,
  p_secret_kind text,
  p_kms_key_arn text,
  p_encrypted_data_key text,
  p_iv text,
  p_ciphertext text,
  p_auth_tag text,
  p_context_version smallint,
  p_lookup_sha256 text,
  p_masked_hint text,
  p_actor_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
              nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
              '') <> 'service_role' then
    raise exception 'tenant_secret_rpc_forbidden: service_role required' using errcode = '42501';
  end if;
  if p_workspace_id is null or p_secret_kind is null then
    raise exception 'tenant_secret_argument_invalid: workspace id and kind are required' using errcode = '22023';
  end if;

  -- Binding metadata exactly as the Vault path writes it (vault-store.ts storeWorkspaceSecret).
  insert into app_private.workspace_secret_bindings as b (
    workspace_id, secret_kind, vault_secret_id, masked_hint, created_by, rotated_by,
    rotated_at, validation_status, last_error_code
  )
  values (
    p_workspace_id, p_secret_kind, null, p_masked_hint, p_actor_user_id, p_actor_user_id,
    timezone('utc', now()), 'unknown', null
  )
  on conflict (workspace_id, secret_kind) do update
    set masked_hint = excluded.masked_hint,
        rotated_by = excluded.rotated_by,
        rotated_at = timezone('utc', now()),
        updated_at = timezone('utc', now()),
        validation_status = 'unknown',
        last_error_code = null;

  insert into app_private.tenant_secret_envelopes as e (
    workspace_id, secret_kind, kms_key_arn, encrypted_data_key, iv, ciphertext, auth_tag,
    context_version, lookup_sha256, created_by, updated_by
  )
  values (
    p_workspace_id, p_secret_kind, p_kms_key_arn, decode(p_encrypted_data_key, 'base64'),
    decode(p_iv, 'base64'), decode(p_ciphertext, 'base64'), decode(p_auth_tag, 'base64'),
    p_context_version, decode(p_lookup_sha256, 'base64'), p_actor_user_id, p_actor_user_id
  )
  on conflict (workspace_id, secret_kind) do update
    set kms_key_arn = excluded.kms_key_arn,
        encrypted_data_key = excluded.encrypted_data_key,
        iv = excluded.iv,
        ciphertext = excluded.ciphertext,
        auth_tag = excluded.auth_tag,
        context_version = excluded.context_version,
        lookup_sha256 = excluded.lookup_sha256,
        updated_by = excluded.updated_by,
        updated_at = timezone('utc', now());
end;
$$;

create or replace function public.sb_tenant_secret_list_bindings(
  p_workspace_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
              nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
              '') <> 'service_role' then
    raise exception 'tenant_secret_rpc_forbidden: service_role required' using errcode = '42501';
  end if;

  -- Same columns and text casts as the Vault path's pg query (vault-store.ts).
  return coalesce((
    select jsonb_agg(
             jsonb_build_object(
               'secret_kind', b.secret_kind,
               'masked_hint', b.masked_hint,
               'last_validated_at', b.last_validated_at::text,
               'validation_status', b.validation_status,
               'last_error_code', b.last_error_code,
               'last_error_message', b.last_error_message,
               'last_validated_details', b.last_validated_details::text,
               'rotated_at', b.rotated_at::text
             )
             order by b.secret_kind
           )
      from app_private.workspace_secret_bindings b
     where b.workspace_id = p_workspace_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.sb_tenant_secret_update_validation(
  p_workspace_id uuid,
  p_secret_kind text,
  p_validation_status text,
  p_last_error_code text,
  p_last_error_message text,
  p_last_validated_details jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
              nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
              '') <> 'service_role' then
    raise exception 'tenant_secret_rpc_forbidden: service_role required' using errcode = '42501';
  end if;

  update app_private.workspace_secret_bindings b
     set last_validated_at = timezone('utc', now()),
         updated_at = timezone('utc', now()),
         validation_status = p_validation_status,
         last_error_code = p_last_error_code,
         last_error_message = p_last_error_message,
         last_validated_details = p_last_validated_details
   where b.workspace_id = p_workspace_id
     and b.secret_kind = p_secret_kind;
end;
$$;

create or replace function public.sb_tenant_secret_resolve_verify_token(
  p_lookup_sha256 text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash bytea;
  v_workspace_id uuid;
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
              nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
              '') <> 'service_role' then
    raise exception 'tenant_secret_rpc_forbidden: service_role required' using errcode = '42501';
  end if;
  if p_lookup_sha256 is null then
    return null;
  end if;
  begin
    v_hash := decode(p_lookup_sha256, 'base64');
  exception when others then
    return null;
  end;
  if octet_length(v_hash) <> 32 then
    return null;
  end if;

  -- Same semantics as the Vault lookup (exact token match, first hit), made deterministic.
  select e.workspace_id into v_workspace_id
    from app_private.tenant_secret_envelopes e
   where e.secret_kind = 'meta-verify-token'
     and e.lookup_sha256 = v_hash
   order by e.updated_at desc, e.workspace_id
   limit 1;
  return v_workspace_id;
end;
$$;

revoke all on function public.sb_tenant_secret_read(uuid, text, text) from public, anon, authenticated;
grant execute on function public.sb_tenant_secret_read(uuid, text, text) to service_role;

revoke all on function public.sb_tenant_secret_upsert(uuid, text, text, text, text, text, text, smallint, text, text, uuid) from public, anon, authenticated;
grant execute on function public.sb_tenant_secret_upsert(uuid, text, text, text, text, text, text, smallint, text, text, uuid) to service_role;

revoke all on function public.sb_tenant_secret_list_bindings(uuid) from public, anon, authenticated;
grant execute on function public.sb_tenant_secret_list_bindings(uuid) to service_role;

revoke all on function public.sb_tenant_secret_update_validation(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.sb_tenant_secret_update_validation(uuid, text, text, text, text, jsonb) to service_role;

revoke all on function public.sb_tenant_secret_resolve_verify_token(text) from public, anon, authenticated;
grant execute on function public.sb_tenant_secret_resolve_verify_token(text) to service_role;

comment on function public.sb_tenant_secret_read(uuid, text, text) is
  'BORD-1113: service_role only. Returns the KMS envelope (base64) or null and writes one tenant_secret_reads audit row.';

commit;
