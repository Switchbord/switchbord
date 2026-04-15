-- JWT custom claims hook: inject workspace_id into Supabase JWT
-- This runs on every token issue/refresh and adds the user's workspace_id
-- to app_metadata, making it available in the JWT without an extra DB query.

CREATE OR REPLACE FUNCTION public.custom_jwt_claims(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claims jsonb;
  user_id uuid;
  workspace_id uuid;
BEGIN
  claims := event -> 'claims';
  user_id := (event ->> 'user_id')::uuid;

  -- Get the user's primary workspace (first by created_at)
  SELECT wm.workspace_id INTO workspace_id
  FROM workspace_members wm
  WHERE wm.user_id = custom_jwt_claims.user_id
  ORDER BY wm.created_at ASC
  LIMIT 1;

  IF workspace_id IS NOT NULL THEN
    claims := jsonb_set(claims, '{app_metadata,workspace_id}', to_jsonb(workspace_id::text));
  END IF;

  RETURN jsonb_set(event, '{claims}', claims);
END;
$$;

-- Grant execute to supabase_auth_admin
GRANT EXECUTE ON FUNCTION public.custom_jwt_claims(jsonb) TO supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.custom_jwt_claims(jsonb) FROM PUBLIC;

COMMENT ON FUNCTION public.custom_jwt_claims IS
  'BORD-155: Injects workspace_id into JWT app_metadata for auth-time workspace resolution.';
