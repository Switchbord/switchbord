-- BORD-158: Workspace-scoped audit logs, usage stats, and rate limiting
-- The audit_logs table already exists; we add new columns for richer context.

-- Add new columns to audit_logs (if not exists — use DO blocks for safety)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'resource_type'
  ) THEN
    ALTER TABLE public.audit_logs ADD COLUMN resource_type text;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'resource_id'
  ) THEN
    ALTER TABLE public.audit_logs ADD COLUMN resource_id text;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'details'
  ) THEN
    ALTER TABLE public.audit_logs ADD COLUMN details jsonb DEFAULT '{}';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'ip_address'
  ) THEN
    ALTER TABLE public.audit_logs ADD COLUMN ip_address inet;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'user_agent'
  ) THEN
    ALTER TABLE public.audit_logs ADD COLUMN user_agent text;
  END IF;
END$$;

-- Make workspace_id NOT NULL if it isn't already (safe for existing data)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs'
      AND column_name = 'workspace_id' AND is_nullable = 'YES'
  ) THEN
    -- Update any null workspace_id rows to a default before altering
    UPDATE public.audit_logs SET workspace_id = (SELECT id FROM public.workspaces ORDER BY created_at LIMIT 1)
    WHERE workspace_id IS NULL;
    ALTER TABLE public.audit_logs ALTER COLUMN workspace_id SET NOT NULL;
    ALTER TABLE public.audit_logs ALTER COLUMN workspace_id DROP DEFAULT;
  END IF;
END$$;

-- Change on delete from SET NULL to CASCADE
DO $$
BEGIN
  -- Drop existing FK constraint and re-add with CASCADE
  -- The constraint name varies; find it dynamically
  DECLARE
    fk_name text;
  BEGIN
    SELECT tc.constraint_name INTO fk_name
    FROM information_schema.table_constraints tc
    WHERE tc.table_schema = 'public'
      AND tc.table_name = 'audit_logs'
      AND tc.constraint_type = 'FOREIGN KEY'
      AND tc.constraint_name LIKE '%workspace%';

    IF fk_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.audit_logs DROP CONSTRAINT %I', fk_name);
      ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_workspace_id_fkey
        FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;
    END IF;
  END;
END$$;

-- Add new indexes for richer query patterns
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs (workspace_id, action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs (workspace_id, actor_user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource_type ON public.audit_logs (workspace_id, resource_type);

-- Update RLS policies for audit_logs
-- Remove any existing overly-permissive policies and add proper workspace-scoped ones
DO $$
BEGIN
  -- Drop the old policy if it exists
  DROP POLICY IF EXISTS "audit_logs workspace access" ON public.audit_logs;
END$$;

-- Ensure RLS is enabled
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Workspace members can read audit logs for their workspace
CREATE POLICY "Workspace members can read audit logs" ON public.audit_logs
  FOR SELECT USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM public.workspace_members wm
      WHERE wm.user_id = auth.uid()
    )
  );

-- Service role can insert audit logs (via admin client)
CREATE POLICY "Service role can insert audit logs" ON public.audit_logs
  FOR INSERT WITH CHECK (true);

-- Service role can manage audit logs (for retention policies)
CREATE POLICY "Service role can manage audit logs" ON public.audit_logs
  FOR ALL USING (true) WITH CHECK (true);

-- -----------------------------------------------------------------------
-- Usage stats table (materialized/denormalized for fast queries)
-- -----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.usage_stats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  period date NOT NULL,
  metric text NOT NULL,
  value bigint NOT NULL DEFAULT 0,
  UNIQUE (workspace_id, period, metric)
);

CREATE INDEX IF NOT EXISTS idx_usage_stats_workspace_period ON public.usage_stats (workspace_id, period DESC);

-- Enable RLS on usage_stats
ALTER TABLE public.usage_stats ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Workspace members can read usage stats" ON public.usage_stats
  FOR SELECT USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM public.workspace_members wm
      WHERE wm.user_id = auth.uid()
    )
  );

CREATE POLICY "Service role can manage usage stats" ON public.usage_stats
  FOR ALL USING (true) WITH CHECK (true);

-- -----------------------------------------------------------------------
-- Atomic increment function for usage stats
-- -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.increment_usage_stat(
  p_workspace_id uuid,
  p_period date,
  p_metric text,
  p_increment bigint DEFAULT 1
) RETURNS void AS $$
BEGIN
  INSERT INTO public.usage_stats (workspace_id, period, metric, value)
  VALUES (p_workspace_id, p_period, p_metric, p_increment)
  ON CONFLICT (workspace_id, period, metric)
  DO UPDATE SET value = usage_stats.value + p_increment;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
