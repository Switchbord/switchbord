-- BORD-732: denormalize tenant workspace onto conversation_label_links.
--
-- This is the second BORD-719-style inherited/link table slice. It keeps the
-- existing parent-based RLS shape intact while adding a direct, validated tenant
-- key so future policies and indexes can scope the link table without relying on
-- two independent parent subqueries.

ALTER TABLE public.conversation_label_links
  ADD COLUMN IF NOT EXISTS workspace_id uuid;

-- conversation_labels.id is already globally unique as the primary key, but a
-- composite unique key is required for the tenant-match foreign key below.
CREATE UNIQUE INDEX IF NOT EXISTS conversation_labels_workspace_id_id_unique
  ON public.conversation_labels (workspace_id, id);

UPDATE public.conversation_label_links AS links
SET workspace_id = conversations.workspace_id
FROM public.conversations AS conversations,
     public.conversation_labels AS labels
WHERE links.conversation_id = conversations.id
  AND links.label_id = labels.id
  AND conversations.workspace_id = labels.workspace_id
  AND links.workspace_id IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.conversation_label_links AS links
    LEFT JOIN public.conversations AS conversations
      ON conversations.id = links.conversation_id
    WHERE conversations.id IS NULL
  ) THEN
    RAISE EXCEPTION 'conversation_label_links contains rows without a parent conversation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.conversation_label_links AS links
    LEFT JOIN public.conversation_labels AS labels
      ON labels.id = links.label_id
    WHERE labels.id IS NULL
  ) THEN
    RAISE EXCEPTION 'conversation_label_links contains rows without a parent label';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.conversation_label_links AS links
    JOIN public.conversations AS conversations
      ON conversations.id = links.conversation_id
    JOIN public.conversation_labels AS labels
      ON labels.id = links.label_id
    WHERE conversations.workspace_id <> labels.workspace_id
  ) THEN
    RAISE EXCEPTION 'conversation_label_links contains cross-workspace parent pairs';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.conversation_label_links
    WHERE workspace_id IS NULL
  ) THEN
    RAISE EXCEPTION 'conversation_label_links.workspace_id backfill left NULL rows';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'conversation_label_links_workspace_id_fkey'
      AND conrelid = 'public.conversation_label_links'::regclass
  ) THEN
    ALTER TABLE public.conversation_label_links
      ADD CONSTRAINT conversation_label_links_workspace_id_fkey
      FOREIGN KEY (workspace_id)
      REFERENCES public.workspaces(id)
      ON DELETE CASCADE
      NOT VALID;
  END IF;
END $$;

ALTER TABLE public.conversation_label_links
  VALIDATE CONSTRAINT conversation_label_links_workspace_id_fkey;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'conversation_label_links_workspace_conversation_match'
      AND conrelid = 'public.conversation_label_links'::regclass
  ) THEN
    ALTER TABLE public.conversation_label_links
      ADD CONSTRAINT conversation_label_links_workspace_conversation_match
      FOREIGN KEY (workspace_id, conversation_id)
      REFERENCES public.conversations(workspace_id, id)
      ON DELETE CASCADE
      NOT VALID;
  END IF;
END $$;

ALTER TABLE public.conversation_label_links
  VALIDATE CONSTRAINT conversation_label_links_workspace_conversation_match;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'conversation_label_links_workspace_label_match'
      AND conrelid = 'public.conversation_label_links'::regclass
  ) THEN
    ALTER TABLE public.conversation_label_links
      ADD CONSTRAINT conversation_label_links_workspace_label_match
      FOREIGN KEY (workspace_id, label_id)
      REFERENCES public.conversation_labels(workspace_id, id)
      ON DELETE CASCADE
      NOT VALID;
  END IF;
END $$;

ALTER TABLE public.conversation_label_links
  VALIDATE CONSTRAINT conversation_label_links_workspace_label_match;

ALTER TABLE public.conversation_label_links
  ALTER COLUMN workspace_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS conversation_label_links_workspace_conversation_idx
  ON public.conversation_label_links (workspace_id, conversation_id);

CREATE INDEX IF NOT EXISTS conversation_label_links_workspace_label_idx
  ON public.conversation_label_links (workspace_id, label_id);

CREATE OR REPLACE FUNCTION public.set_conversation_label_links_workspace_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  conversation_workspace_id uuid;
  label_workspace_id uuid;
BEGIN
  SELECT conversations.workspace_id
  INTO conversation_workspace_id
  FROM public.conversations AS conversations
  WHERE conversations.id = NEW.conversation_id;

  IF conversation_workspace_id IS NULL THEN
    RAISE EXCEPTION 'conversation_label_links parent conversation not found';
  END IF;

  SELECT labels.workspace_id
  INTO label_workspace_id
  FROM public.conversation_labels AS labels
  WHERE labels.id = NEW.label_id;

  IF label_workspace_id IS NULL THEN
    RAISE EXCEPTION 'conversation_label_links parent label not found';
  END IF;

  IF conversation_workspace_id <> label_workspace_id THEN
    RAISE EXCEPTION 'conversation_label_links parent workspace mismatch';
  END IF;

  IF NEW.workspace_id IS NULL THEN
    NEW.workspace_id := conversation_workspace_id;
  ELSIF NEW.workspace_id <> conversation_workspace_id THEN
    RAISE EXCEPTION 'conversation_label_links workspace_id mismatch';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_conversation_label_links_workspace_id
  ON public.conversation_label_links;

CREATE TRIGGER trg_conversation_label_links_workspace_id
  BEFORE INSERT OR UPDATE OF conversation_id, label_id, workspace_id
  ON public.conversation_label_links
  FOR EACH ROW
  EXECUTE FUNCTION public.set_conversation_label_links_workspace_id();

COMMENT ON COLUMN public.conversation_label_links.workspace_id IS
  'Tenant workspace denormalized from conversation and label parents for direct RLS and index scoping.';
