-- BORD-352: Marketing Messages API columns on channels
-- mm_api_enabled is set to true when a MM_LITE_TERMS_SIGNED webhook is received
-- for this channel's WABA. mm_ad_account_id stores the linked read-only ad account
-- from an AD_ACCOUNT_LINKED webhook (used for MM API Insights in Phase 2).

ALTER TABLE public.channels
  ADD COLUMN IF NOT EXISTS mm_api_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS mm_ad_account_id TEXT;

COMMENT ON COLUMN public.channels.mm_api_enabled   IS 'True once MM_LITE_TERMS_SIGNED webhook received for this channel WABA';
COMMENT ON COLUMN public.channels.mm_ad_account_id IS 'Linked read-only ad account ID from AD_ACCOUNT_LINKED webhook, used for MM API Insights';
