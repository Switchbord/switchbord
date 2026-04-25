-- BORD-356: Campaign MM Insights — ad_id column + campaign_mm_metrics table.
--
-- 1. messages.mm_ad_id — stores the ad_id returned in the MM API send response.
--    Used as the handle for the Meta Insights API to poll per-template metrics
--    (impressions, clicks, read rates) in a future cron job.
--
-- 2. campaign_mm_metrics — daily rollup table populated by the Insights API
--    polling cron (to be wired up in a follow-on ticket). The table is ready
--    now so the frontend can query it and the analytics UI can display data as
--    soon as polling is live.

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS mm_ad_id text;

COMMENT ON COLUMN public.messages.mm_ad_id IS
  'ad_id returned in the MM API send response. Used as the handle for the Meta Insights API — BORD-356.';

-- ─── campaign_mm_metrics ───────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.campaign_mm_metrics (
  id            uuid        NOT NULL DEFAULT gen_random_uuid(),
  campaign_id   uuid        NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  date          date        NOT NULL,
  sent          integer     NOT NULL DEFAULT 0,
  delivered     integer     NOT NULL DEFAULT 0,
  read_count    integer     NOT NULL DEFAULT 0,
  clicked       integer     NOT NULL DEFAULT 0,
  synced_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, date)
);

CREATE INDEX IF NOT EXISTS campaign_mm_metrics_campaign_id_idx
  ON public.campaign_mm_metrics (campaign_id);

COMMENT ON TABLE public.campaign_mm_metrics IS
  'Daily per-campaign Meta MM Insights API rollup. Populated by the insights polling cron — BORD-356.';

-- Row-level security: restrict reads to workspace members (same pattern as
-- other campaign tables — campaigns are scoped via workspace_id join).
ALTER TABLE public.campaign_mm_metrics ENABLE ROW LEVEL SECURITY;

-- Service-role (admin client) has unrestricted access; app-level reads come
-- through server-side admin clients so no anon/authenticated policy needed.
CREATE POLICY "service role full access"
  ON public.campaign_mm_metrics
  TO service_role
  USING (true)
  WITH CHECK (true);
