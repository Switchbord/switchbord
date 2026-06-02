-- BORD-406 follow-up / PR #1368 replacement: server-side membership filtering
-- for inbox conversation lists.
--
-- PostgREST encodes SELECT filters into GET URLs. Large label/assignee filters
-- that first materialize hundreds of conversation IDs client-side and then pass
-- them back through `.in("id", ids)` can exceed nginx's 8 KiB URL limit and turn
-- inbox pagination into 400/500 responses. This function keeps membership tests,
-- archive/group filters, ordering, and offset/keyset pagination inside Postgres
-- and returns only the small page of conversation IDs the adapter needs to
-- hydrate through the existing list path.
CREATE OR REPLACE FUNCTION public.list_filtered_conversation_ids(
  p_workspace_id uuid,
  p_label_ids uuid[] DEFAULT NULL,
  p_assignee_ids uuid[] DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_cursor_last_message_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL,
  p_include_archived boolean DEFAULT false,
  p_archived_only boolean DEFAULT false,
  p_groups_only boolean DEFAULT false
)
RETURNS TABLE(conversation_id uuid, last_message_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH normalized AS (
    SELECT
      COALESCE(p_label_ids, '{}'::uuid[]) AS label_ids,
      COALESCE(p_assignee_ids, '{}'::uuid[]) AS assignee_ids,
      LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200) AS safe_limit,
      GREATEST(COALESCE(p_offset, 0), 0) AS safe_offset,
      p_cursor_last_message_at AS cursor_last_message_at,
      p_cursor_id AS cursor_id
  )
  SELECT conversations.id AS conversation_id,
         conversations.last_message_at
  FROM public.conversations AS conversations
  CROSS JOIN normalized
  WHERE conversations.workspace_id = p_workspace_id
    AND (
      p_archived_only
      OR p_include_archived
      OR conversations.archived_at IS NULL
    )
    AND (
      NOT p_archived_only
      OR conversations.archived_at IS NOT NULL
    )
    AND (
      NOT p_groups_only
      OR conversations.metadata->>'chatType' = 'group'
      OR conversations.metadata->>'conversationType' = 'group'
      OR conversations.metadata->>'type' = 'group'
      OR conversations.metadata->>'isGroup' = 'true'
    )
    AND (
      cardinality(normalized.label_ids) = 0
      OR NOT EXISTS (
        SELECT 1
        FROM unnest(normalized.label_ids) AS required(label_id)
        WHERE NOT EXISTS (
          SELECT 1
          FROM public.conversation_label_links AS links
          WHERE links.workspace_id = p_workspace_id
            AND links.conversation_id = conversations.id
            AND links.label_id = required.label_id
        )
      )
    )
    AND (
      cardinality(normalized.assignee_ids) = 0
      OR conversations.assignee_user_id = ANY(normalized.assignee_ids)
      OR EXISTS (
        SELECT 1
        FROM public.conversation_assignees AS assignees
        WHERE assignees.workspace_id = p_workspace_id
          AND assignees.conversation_id = conversations.id
          AND assignees.user_id = ANY(normalized.assignee_ids)
      )
    )
    AND (
      normalized.cursor_last_message_at IS NULL
      OR normalized.cursor_id IS NULL
      OR conversations.last_message_at < normalized.cursor_last_message_at
      OR (
        conversations.last_message_at = normalized.cursor_last_message_at
        AND conversations.id < normalized.cursor_id
      )
    )
  ORDER BY conversations.last_message_at DESC, conversations.id DESC
  LIMIT (SELECT safe_limit FROM normalized)
  OFFSET CASE
    WHEN p_cursor_last_message_at IS NULL OR p_cursor_id IS NULL
      THEN (SELECT safe_offset FROM normalized)
    ELSE 0
  END;
$$;

REVOKE ALL ON FUNCTION public.list_filtered_conversation_ids(
  uuid,
  uuid[],
  uuid[],
  integer,
  integer,
  timestamptz,
  uuid,
  boolean,
  boolean,
  boolean
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.list_filtered_conversation_ids(
  uuid,
  uuid[],
  uuid[],
  integer,
  integer,
  timestamptz,
  uuid,
  boolean,
  boolean,
  boolean
) TO service_role;
