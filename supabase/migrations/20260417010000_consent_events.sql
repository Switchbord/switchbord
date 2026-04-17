-- BORD-193: Consent ledger + STOP/START keyword handler
-- Adds consent_events table, contacts.consent_state column, and trigger that
-- keeps the denormalized state in sync with the ledger.

-- ---------------------------------------------------------------------------
-- 1. consent_events table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  channel_id uuid REFERENCES public.channels(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('opted_in', 'opted_out', 'reconfirmed', 'expired')),
  source text NOT NULL CHECK (source IN ('keyword', 'api', 'import', 'ui')),
  actor text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_consent_events_contact_created
  ON public.consent_events (workspace_id, contact_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_consent_events_event_type_created
  ON public.consent_events (workspace_id, event_type, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. contacts.consent_state (denormalized for fast filtering during dispatch)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'contacts' AND column_name = 'consent_state'
  ) THEN
    ALTER TABLE public.contacts
      ADD COLUMN consent_state text NOT NULL DEFAULT 'unknown'
        CHECK (consent_state IN ('unknown', 'opted_in', 'opted_out'));
  END IF;
END$$;

CREATE INDEX IF NOT EXISTS idx_contacts_workspace_consent_state
  ON public.contacts (workspace_id, consent_state);

-- Backfill: contacts already marked as unsubscribed should reflect opted_out.
UPDATE public.contacts
SET consent_state = 'opted_out'
WHERE subscriber_status = 'unsubscribed' AND consent_state = 'unknown';

-- ---------------------------------------------------------------------------
-- 3. Trigger: keep contacts.consent_state in sync with latest consent_event
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_consent_event() RETURNS trigger AS $$
DECLARE
  new_state text;
BEGIN
  -- Map event_type -> consent_state
  IF NEW.event_type IN ('opted_in', 'reconfirmed') THEN
    new_state := 'opted_in';
  ELSIF NEW.event_type IN ('opted_out', 'expired') THEN
    new_state := 'opted_out';
  ELSE
    new_state := NULL;
  END IF;

  IF new_state IS NOT NULL THEN
    UPDATE public.contacts
      SET consent_state = new_state,
          updated_at = timezone('utc', now())
      WHERE id = NEW.contact_id
        AND workspace_id = NEW.workspace_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_consent_events_apply ON public.consent_events;
CREATE TRIGGER trg_consent_events_apply
  AFTER INSERT ON public.consent_events
  FOR EACH ROW EXECUTE FUNCTION public.apply_consent_event();

-- ---------------------------------------------------------------------------
-- 4. Row Level Security
-- ---------------------------------------------------------------------------
ALTER TABLE public.consent_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Workspace member can select consent events" ON public.consent_events;
CREATE POLICY "Workspace member can select consent events" ON public.consent_events
  FOR SELECT USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM public.workspace_members wm
      WHERE wm.user_id = auth.uid()
    )
  );

-- Service role is allowed to insert/manage via the admin client.
DROP POLICY IF EXISTS "Service role can manage consent events" ON public.consent_events;
CREATE POLICY "Service role can manage consent events" ON public.consent_events
  FOR ALL USING (true) WITH CHECK (true);
