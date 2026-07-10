-- Durable, workspace-scoped inbox flags. A rule is evaluated only for newly
-- inserted inbound messages; active instances remain active until an operator
-- explicitly unflags the conversation.

CREATE TABLE IF NOT EXISTS public.inbox_flag_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  match_text text NOT NULL CHECK (char_length(btrim(match_text)) BETWEEN 1 AND 500),
  color text NOT NULL CHECK (color IN ('amber', 'rose', 'violet', 'sky', 'emerald')),
  behavior text NOT NULL DEFAULT 'send_to_top' CHECK (behavior = 'send_to_top'),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS inbox_flag_rules_workspace_active_idx
  ON public.inbox_flag_rules (workspace_id, is_active);

-- The flag instance carries a denormalized workspace_id so every relationship
-- below can be tenant-scoped. The composite parent key makes that redundant
-- column enforceable rather than advisory.
CREATE UNIQUE INDEX IF NOT EXISTS inbox_flag_rules_workspace_id_id_unique
  ON public.inbox_flag_rules (workspace_id, id);

-- conversations already has this key from the assignment migration. Keep this
-- migration independently safe for databases provisioned from a partial schema.
CREATE UNIQUE INDEX IF NOT EXISTS conversations_workspace_id_id_unique
  ON public.conversations (workspace_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS messages_workspace_id_id_unique
  ON public.messages (workspace_id, id);

CREATE TABLE IF NOT EXISTS public.conversation_flag_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES public.inbox_flag_rules(id) ON DELETE CASCADE,
  activated_by_message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  activated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  deactivated_at timestamptz,
  deactivated_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

-- A plain UUID FK only proves that a parent exists. These composite FKs prove
-- that a service-role write cannot attach an instance to a conversation, rule,
-- or activating message in another workspace.
ALTER TABLE public.conversation_flag_instances
  ADD CONSTRAINT conversation_flag_instances_workspace_conversation_fkey
  FOREIGN KEY (workspace_id, conversation_id)
  REFERENCES public.conversations(workspace_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.conversation_flag_instances
  ADD CONSTRAINT conversation_flag_instances_workspace_rule_fkey
  FOREIGN KEY (workspace_id, rule_id)
  REFERENCES public.inbox_flag_rules(workspace_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.conversation_flag_instances
  ADD CONSTRAINT conversation_flag_instances_workspace_activated_message_fkey
  FOREIGN KEY (workspace_id, activated_by_message_id)
  REFERENCES public.messages(workspace_id, id)
  ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS conversation_flag_instances_one_active_rule_idx
  ON public.conversation_flag_instances (conversation_id, rule_id)
  WHERE deactivated_at IS NULL;

CREATE INDEX IF NOT EXISTS conversation_flag_instances_active_lookup_idx
  ON public.conversation_flag_instances (workspace_id, conversation_id, activated_at DESC)
  WHERE deactivated_at IS NULL;

-- Bounded first-page overlay for active flags. The inbox asks for the most
-- recently activated active instances, then hydrates their conversations even
-- when their last message falls below the ordinary recency keyset window.
CREATE INDEX IF NOT EXISTS conversation_flag_instances_active_overlay_idx
  ON public.conversation_flag_instances (workspace_id, activated_at DESC, conversation_id)
  WHERE deactivated_at IS NULL;

CREATE OR REPLACE FUNCTION public.activate_inbox_flags_for_inbound_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.direction <> 'inbound' OR btrim(COALESCE(NEW.body, '')) = '' THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.conversation_flag_instances (
    workspace_id,
    conversation_id,
    rule_id,
    activated_by_message_id,
    activated_at
  )
  SELECT
    NEW.workspace_id,
    NEW.conversation_id,
    rule.id,
    NEW.id,
    NEW.created_at
  FROM public.inbox_flag_rules AS rule
  WHERE rule.workspace_id = NEW.workspace_id
    AND rule.is_active
    AND position(lower(rule.match_text) IN lower(NEW.body)) > 0
  ON CONFLICT (conversation_id, rule_id) WHERE deactivated_at IS NULL DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS messages_activate_inbox_flags ON public.messages;
CREATE TRIGGER messages_activate_inbox_flags
AFTER INSERT ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.activate_inbox_flags_for_inbound_message();

ALTER TABLE public.inbox_flag_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_flag_instances ENABLE ROW LEVEL SECURITY;

-- Service-role/database adapters own reads and writes. No broad client policy
-- is added: this keeps rule definitions and active instances workspace-safe.
