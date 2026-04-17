-- BORD-194: Welcome wizard telemetry — track per-step onboarding completions.

BEGIN;

CREATE TABLE IF NOT EXISTS public.onboarding_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  step_name text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_onboarding_events_workspace_user
  ON public.onboarding_events(workspace_id, user_id, completed_at DESC);

CREATE INDEX IF NOT EXISTS idx_onboarding_events_step
  ON public.onboarding_events(workspace_id, step_name);

ALTER TABLE public.onboarding_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "onboarding_events workspace access"
  ON public.onboarding_events
  FOR ALL
  TO authenticated
  USING (app.has_workspace_access(workspace_id))
  WITH CHECK (app.has_workspace_access(workspace_id));

COMMIT;
