-- Inbox opt-out override (operator-initiated re-subscribe with audit trail).
--
-- Operators need a way to override a contact's opted_out state directly from
-- the /inbox conversation actions menu — for example when a customer who is
-- actively replying was wrongly suppressed and the operator confirms consent
-- out-of-band. The override is recorded as a first-class consent_event so the
-- existing apply_consent_event() trigger flips contacts.consent_state back to
-- 'opted_in' and the audit trail captures WHO overrode and WHY.
--
-- This migration only widens the consent_events.source CHECK constraint:
--   * adds 'override' for the new operator override path;
--   * reconciles two values the application already inserts but that the
--     original BORD-193 CHECK omitted ('inbound_message', 'campaign_button'),
--     closing a latent constraint-vs-code drift.
--
-- No data is mutated. The override actor + reason live in consent_events.actor
-- and consent_events.metadata (jsonb), so no new column or table is required —
-- the ledger IS the audit record.
--
-- The DROP is name-agnostic: the original inline CHECK was unnamed and Postgres
-- auto-named it (conventionally consent_events_source_check), but we drop ANY
-- CHECK constraint on this table whose definition references the source column
-- so this migration is correct regardless of the exact historical name.

DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.consent_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%source%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.consent_events DROP CONSTRAINT %I',
      v_conname
    );
  END LOOP;

  ALTER TABLE public.consent_events
    ADD CONSTRAINT consent_events_source_check
    CHECK (source IN (
      'keyword',
      'api',
      'import',
      'ui',
      'inbound_message',
      'campaign_button',
      'override'
    ));
END$$;

COMMENT ON COLUMN public.consent_events.source IS
  'Origin of the consent event. ''override'' = operator manually overrode an '
  'opt-out from the inbox; see actor (operator auth.users.id) and '
  'metadata.reason / metadata.overriddenBy / metadata.previousConsentState.';
