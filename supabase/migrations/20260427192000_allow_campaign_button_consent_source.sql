-- BORD/Futura: Allow campaign reply buttons to write consent ledger events.
-- PR #743 adds `campaign_button` as the source for marketing opt-out buttons.

ALTER TABLE public.consent_events
  DROP CONSTRAINT IF EXISTS consent_events_source_check;

ALTER TABLE public.consent_events
  ADD CONSTRAINT consent_events_source_check
  CHECK (source IN ('keyword', 'api', 'import', 'ui', 'inbound_message', 'campaign_button'));
