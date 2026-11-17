-- BORD-1085 local harness: the two app_private functions that production has but no
-- migration creates (pg_proc shows them; their bodies are not versioned). run.sh applies this
-- right before 20260421000001_vault_rpc_wrappers.sql, whose wrappers call them. LOCAL ONLY.
-- Modelled the risky way: SECURITY DEFINER, default ACL (PUBLIC EXECUTE), no pinned
-- search_path, unqualified names that only resolve through the wrapper's search_path. If the
-- BORD-1085 search_path pinning broke name resolution, the service_role probes would fail.

set check_function_bodies = off;

create or replace function app_private.read_workspace_secret(p_workspace_id uuid, p_secret_kind text)
returns text
language sql
security definer
as $$
  select ds.decrypted_secret
    from workspace_secret_bindings b
    join decrypted_secrets ds on ds.id = b.vault_secret_id
   where b.workspace_id = p_workspace_id
     and b.secret_kind = p_secret_kind
$$;

create or replace function app_private.resolve_workspace_by_verify_token(p_verify_token text)
returns uuid
language sql
security definer
as $$
  select b.workspace_id
    from workspace_secret_bindings b
    join decrypted_secrets ds on ds.id = b.vault_secret_id
   where b.secret_kind = 'meta-verify-token'
     and ds.decrypted_secret = p_verify_token
   limit 1
$$;

reset check_function_bodies;
