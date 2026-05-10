-- Group conversation metadata foundation for Meta Groups API.
-- The first implementation stores group identifiers in conversations.metadata
-- so hosted workspaces can ingest internal team groups before generated DB types
-- include first-class group columns.

CREATE INDEX IF NOT EXISTS conversations_group_metadata_idx
  ON public.conversations (workspace_id, ((metadata ->> 'chatType')))
  WHERE metadata ->> 'chatType' = 'group'
     OR metadata ->> 'conversationType' = 'group'
     OR metadata ->> 'type' = 'group'
     OR metadata ->> 'isGroup' = 'true';
