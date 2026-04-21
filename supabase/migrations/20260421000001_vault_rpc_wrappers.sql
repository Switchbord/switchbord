-- Public schema wrappers for vault RPC calls via PostgREST.
--
-- PostgREST only exposes functions in the `public` schema via the /rpc endpoint.
-- The actual vault logic lives in `app_private`, so these thin SECURITY DEFINER
-- wrappers delegate to the private implementations while being callable from
-- the Supabase JS client with the service role key.
--
-- This enables the vault read path to work without a direct pg connection
-- (SUPABASE_DB_URL), using only NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY.

begin;

-- ---------------------------------------------------------------------------
-- public.sb_read_workspace_secret
-- Decrypts and returns a workspace vault secret by kind.
-- Delegates to app_private.read_workspace_secret (SECURITY DEFINER).
-- ---------------------------------------------------------------------------
create or replace function public.sb_read_workspace_secret(
    p_workspace_id uuid,
    p_secret_kind  text
)
returns text
language sql
security definer
set search_path = app_private, vault, public
as $$
    select app_private.read_workspace_secret(p_workspace_id, p_secret_kind);
$$;

grant execute on function public.sb_read_workspace_secret(uuid, text) to service_role;
grant execute on function public.sb_read_workspace_secret(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- public.sb_resolve_workspace_by_verify_token
-- Resolves a workspace UUID from a Meta webhook verify token.
-- Delegates to app_private.resolve_workspace_by_verify_token (SECURITY DEFINER).
-- ---------------------------------------------------------------------------
create or replace function public.sb_resolve_workspace_by_verify_token(
    p_verify_token text
)
returns uuid
language sql
security definer
set search_path = app_private, vault, public
as $$
    select app_private.resolve_workspace_by_verify_token(p_verify_token);
$$;

grant execute on function public.sb_resolve_workspace_by_verify_token(text) to service_role;
grant execute on function public.sb_resolve_workspace_by_verify_token(text) to authenticated;

commit;
