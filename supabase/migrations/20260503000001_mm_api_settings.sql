-- BORD-369: MM API settings columns on channels
-- mm_api_tos_signed / mm_api_tos_signed_at track whether the WABA has signed
-- the Meta MM API Terms of Service (set by MM_LITE_TERMS_SIGNED webhook).
-- marketing_send_mode controls whether outbound marketing templates are sent via
-- Cloud API (default), MM API with Cloud API fallback, or MM API strict (fail if
-- not onboarded).  mm_api_message_activity_sharing controls read-receipt sharing
-- with Meta for MM API messages.

ALTER TABLE public.channels
  ADD COLUMN IF NOT EXISTS mm_api_tos_signed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mm_api_tos_signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS marketing_send_mode text NOT NULL DEFAULT 'cloud_api'
    CHECK (marketing_send_mode IN ('cloud_api', 'mm_api', 'mm_api_strict')),
  ADD COLUMN IF NOT EXISTS mm_api_message_activity_sharing boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.channels.mm_api_tos_signed IS 'True once MM_LITE_TERMS_SIGNED webhook received and ToS confirmed for this WABA';
COMMENT ON COLUMN public.channels.mm_api_tos_signed_at IS 'Timestamp when MM API ToS were signed (set by MM_LITE_TERMS_SIGNED webhook)';
COMMENT ON COLUMN public.channels.marketing_send_mode IS 'Controls how marketing templates are dispatched: cloud_api (default), mm_api (with fallback), or mm_api_strict';
COMMENT ON COLUMN public.channels.mm_api_message_activity_sharing IS 'When true, read receipts for MM API messages are shared with Meta';
