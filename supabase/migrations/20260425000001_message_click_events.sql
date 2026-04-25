CREATE TABLE IF NOT EXISTS public.message_click_events (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  provider_message_id text,
  wa_id text NOT NULL,
  click_component text,
  click_id text,
  tracking_token text,
  product_id text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_click_events_workspace_idx ON public.message_click_events(workspace_id);
CREATE INDEX IF NOT EXISTS message_click_events_message_idx ON public.message_click_events(message_id);
-- RLS: workspace isolation
ALTER TABLE public.message_click_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "workspace_isolation" ON public.message_click_events
  FOR ALL USING (workspace_id IN (
    SELECT workspace_id FROM public.workspace_members WHERE user_id = auth.uid()
  ));
