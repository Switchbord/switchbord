-- BORD-354: Add marketing_lite_opted_in column to contacts table.
-- Tracks whether a contact has opted into the Meta marketing_lite tier
-- (lighter frequency cap). Updated by the marketing_lite webhook field handler.

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS marketing_lite_opted_in boolean DEFAULT false;

COMMENT ON COLUMN public.contacts.marketing_lite_opted_in IS
  'True when the contact has opted into the Meta marketing_lite tier (lighter frequency cap). Updated via the marketing_lite webhook field — BORD-354.';
