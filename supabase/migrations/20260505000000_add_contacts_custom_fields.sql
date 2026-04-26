-- Add missing custom_fields column to contacts table.
-- The custom-contact-fields adapter expects this column but it was never created in production.
-- This is a non-breaking addition: existing rows default to empty object.

ALTER TABLE public.contacts
ADD COLUMN IF NOT EXISTS custom_fields jsonb DEFAULT '{}'::jsonb;

-- Backfill existing rows so the default is materialised (helps with some query patterns).
UPDATE public.contacts
SET custom_fields = '{}'::jsonb
WHERE custom_fields IS NULL;
