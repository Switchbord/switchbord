-- BORD-189: Persist Meta account_alerts webhook payloads

BEGIN;

CREATE TABLE IF NOT EXISTS public.account_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  webhook_event_id uuid NOT NULL REFERENCES public.webhook_events(id) ON DELETE CASCADE,
  waba_id text,
  phone_number_id text,
  alert_code text,
  alert_type text,
  alert_severity text,
  alert_status text,
  alert_timestamp timestamptz NOT NULL,
  dedupe_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (workspace_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_account_alerts_workspace_alert_timestamp
  ON public.account_alerts(workspace_id, alert_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_account_alerts_workspace_channel
  ON public.account_alerts(workspace_id, channel_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_account_alerts_webhook_event
  ON public.account_alerts(webhook_event_id);

CREATE INDEX IF NOT EXISTS idx_account_alerts_payload_gin
  ON public.account_alerts USING gin(payload);

CREATE TRIGGER trg_account_alerts_updated_at
  BEFORE UPDATE ON public.account_alerts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE public.account_alerts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "account_alerts workspace access"
  ON public.account_alerts
  FOR ALL
  TO authenticated
  USING (app.has_workspace_access(workspace_id))
  WITH CHECK (app.has_workspace_access(workspace_id));

COMMIT;
