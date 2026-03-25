begin;

create schema if not exists app_private;

create table if not exists app_private.workspace_secret_bindings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  secret_kind text not null check (
    secret_kind in (
      'meta-access-token',
      'webhook-signing-secret',
      'meta-verify-token'
    )
  ),
  vault_secret_id uuid not null,
  masked_hint text,
  created_by uuid references auth.users(id) on delete set null,
  rotated_by uuid references auth.users(id) on delete set null,
  rotated_at timestamptz not null default timezone('utc', now()),
  last_validated_at timestamptz,
  validation_status text not null default 'unknown' check (
    validation_status in ('unknown', 'valid', 'invalid')
  ),
  last_error_code text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, secret_kind)
);

comment on table app_private.workspace_secret_bindings is
  'Stores per-workspace secret references and validation metadata. Plaintext lives only in Vault.';

revoke all on schema app_private from public, anon, authenticated;
revoke all on all tables in schema app_private from public, anon, authenticated;

commit;
