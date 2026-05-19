-- BORD-715: enforce tenant resolution for stored webhook events.
--
-- The live preflight before this migration showed zero rows with
-- public.webhook_events.workspace_id IS NULL. Keep the explicit guard so the
-- migration fails closed if a future environment contains unresolved rows.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.webhook_events
    WHERE workspace_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot set public.webhook_events.workspace_id NOT NULL: unresolved webhook_events rows still exist';
  END IF;
END $$;

ALTER TABLE public.webhook_events
  ALTER COLUMN workspace_id SET NOT NULL;

COMMENT ON COLUMN public.webhook_events.workspace_id IS
  'Tenant workspace resolved for every stored webhook event. Unresolved raw webhooks must be rejected or staged outside this tenant-scoped table.';
