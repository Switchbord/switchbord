-- BORD-719: denormalize workspace_id onto campaign_mm_metrics.
-- This is the first low-blast-radius inherited-workspace slice: live table is empty,
-- and future rows can be constrained directly to the parent campaign workspace.

ALTER TABLE public.campaign_mm_metrics
  ADD COLUMN IF NOT EXISTS workspace_id uuid;

UPDATE public.campaign_mm_metrics metrics
SET workspace_id = campaigns.workspace_id
FROM public.campaigns campaigns
WHERE metrics.campaign_id = campaigns.id
  AND metrics.workspace_id IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.campaign_mm_metrics
    WHERE workspace_id IS NULL
  ) THEN
    RAISE EXCEPTION 'campaign_mm_metrics.workspace_id backfill left NULL rows';
  END IF;
END $$;

ALTER TABLE public.campaign_mm_metrics
  ADD CONSTRAINT campaign_mm_metrics_workspace_id_fkey
  FOREIGN KEY (workspace_id)
  REFERENCES public.workspaces(id)
  ON DELETE CASCADE
  NOT VALID;

ALTER TABLE public.campaign_mm_metrics
  VALIDATE CONSTRAINT campaign_mm_metrics_workspace_id_fkey;

ALTER TABLE public.campaign_mm_metrics
  ADD CONSTRAINT campaign_mm_metrics_workspace_campaign_match
  FOREIGN KEY (workspace_id, campaign_id)
  REFERENCES public.campaigns(workspace_id, id)
  ON DELETE CASCADE
  NOT VALID;

ALTER TABLE public.campaign_mm_metrics
  VALIDATE CONSTRAINT campaign_mm_metrics_workspace_campaign_match;

ALTER TABLE public.campaign_mm_metrics
  ALTER COLUMN workspace_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS campaign_mm_metrics_workspace_campaign_date_idx
  ON public.campaign_mm_metrics (workspace_id, campaign_id, date DESC);

CREATE OR REPLACE FUNCTION public.set_campaign_mm_metrics_workspace_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  parent_workspace_id uuid;
BEGIN
  SELECT c.workspace_id
  INTO parent_workspace_id
  FROM public.campaigns c
  WHERE c.id = NEW.campaign_id;

  IF parent_workspace_id IS NULL THEN
    RAISE EXCEPTION 'campaign_mm_metrics campaign % not found', NEW.campaign_id;
  END IF;

  IF NEW.workspace_id IS NULL THEN
    NEW.workspace_id := parent_workspace_id;
  ELSIF NEW.workspace_id <> parent_workspace_id THEN
    RAISE EXCEPTION 'campaign_mm_metrics workspace_id % does not match campaign workspace_id %',
      NEW.workspace_id,
      parent_workspace_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_campaign_mm_metrics_workspace_id ON public.campaign_mm_metrics;
CREATE TRIGGER trg_campaign_mm_metrics_workspace_id
  BEFORE INSERT OR UPDATE OF campaign_id, workspace_id ON public.campaign_mm_metrics
  FOR EACH ROW
  EXECUTE FUNCTION public.set_campaign_mm_metrics_workspace_id();

COMMENT ON COLUMN public.campaign_mm_metrics.workspace_id IS
  'Tenant workspace denormalized from campaigns.workspace_id for direct RLS and index scoping.';
