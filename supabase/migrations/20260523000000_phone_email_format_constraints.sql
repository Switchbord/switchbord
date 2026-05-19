-- BORD-716: add format constraints for clean high-risk phone/email fields.
-- Historical dirty rows remain in public.contacts and are intentionally excluded
-- from this first constraint slice until a controlled cleanup plan is approved.

ALTER TABLE public.channels
  ADD CONSTRAINT channels_phone_number_e164_format
  CHECK (phone_number_e164 IS NULL OR phone_number_e164 ~ '^\+[1-9]\d{1,14}$') NOT VALID;

ALTER TABLE public.channels
  VALIDATE CONSTRAINT channels_phone_number_e164_format;

ALTER TABLE public.website_widget_visitors
  ADD CONSTRAINT website_widget_visitors_verified_phone_e164_format
  CHECK (verified_phone_e164 IS NULL OR verified_phone_e164 ~ '^\+[1-9]\d{1,14}$') NOT VALID;

ALTER TABLE public.website_widget_visitors
  VALIDATE CONSTRAINT website_widget_visitors_verified_phone_e164_format;

ALTER TABLE public.website_widget_visitors
  ADD CONSTRAINT website_widget_visitors_verified_email_format
  CHECK (verified_email IS NULL OR verified_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') NOT VALID;

ALTER TABLE public.website_widget_visitors
  VALIDATE CONSTRAINT website_widget_visitors_verified_email_format;

ALTER TABLE public.website_widget_visitors
  ADD CONSTRAINT website_widget_visitors_email_format
  CHECK (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') NOT VALID;

ALTER TABLE public.website_widget_visitors
  VALIDATE CONSTRAINT website_widget_visitors_email_format;

ALTER TABLE public.workspace_invites
  ADD CONSTRAINT workspace_invites_email_format
  CHECK (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') NOT VALID;

ALTER TABLE public.workspace_invites
  VALIDATE CONSTRAINT workspace_invites_email_format;

ALTER TABLE public.broadcast_outbox
  ADD CONSTRAINT broadcast_outbox_phone_number_e164_format
  CHECK (phone_number ~ '^\+[1-9]\d{1,14}$') NOT VALID;

ALTER TABLE public.broadcast_outbox
  VALIDATE CONSTRAINT broadcast_outbox_phone_number_e164_format;
