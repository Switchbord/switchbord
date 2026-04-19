-- BORD-91: Auto-assignment rules — round-robin and queue-based conversation routing

CREATE TABLE IF NOT EXISTS assignment_rules (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name      text NOT NULL,
  type      text NOT NULL CHECK (type IN ('round_robin', 'queue_based')),
  is_active boolean NOT NULL DEFAULT true,
  config    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assignment_rules_workspace_id
  ON assignment_rules(workspace_id);

CREATE INDEX IF NOT EXISTS idx_assignment_rules_workspace_active
  ON assignment_rules(workspace_id) WHERE is_active = true;

COMMENT ON TABLE assignment_rules IS 'BORD-91: Auto-assignment rules for incoming conversations';
COMMENT ON COLUMN assignment_rules.type IS 'round_robin: rotate through members; queue_based: assign from named queues';
COMMENT ON COLUMN assignment_rules.config IS 'round_robin: { member_ids: string[], current_index: number }; queue_based: { queues: { name: string, member_ids: string[] }[], default_queue: string }';
