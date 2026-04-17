-- BORD-289: Template lifecycle webhooks
-- Adds rejection_reasons and quality_score columns to the templates table
-- to capture structured data from Meta's TEMPLATE_STATUS_UPDATE webhooks.

ALTER TABLE public.templates
  ADD COLUMN IF NOT EXISTS rejection_reasons jsonb DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS quality_score jsonb DEFAULT NULL;
