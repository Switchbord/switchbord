-- AI "needs a reply" triage for the inbox (Settings → Inbox).
--
-- When a workspace turns it on, the worker (apps/worker/src/jobs/reply-triage-sweep.ts)
-- reads the last 1-5 messages of each conversation whose latest message is a new
-- inbound one, asks the chosen OpenRouter model whether the business still owes a
-- reply, and stores the answer here. The inbox shows a "!" on the conversation
-- while that answer is yes and the customer's message is still the latest one.
--
-- Additive only. The app and the worker read both tables fail-soft, so deploying
-- the code before this migration is applied leaves the feature unavailable
-- (Settings shows it) and changes nothing else.

CREATE TABLE IF NOT EXISTS public.inbox_reply_triage_settings (
  workspace_id uuid PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  -- OpenRouter model id, e.g. google/gemini-2.5-flash-lite.
  model text NOT NULL DEFAULT 'google/gemini-2.5-flash-lite'
    CHECK (char_length(model) BETWEEN 3 AND 200),
  -- How many of the latest messages the model reads.
  context_messages smallint NOT NULL DEFAULT 5
    CHECK (context_messages BETWEEN 1 AND 5),
  -- Written by the worker so Settings can show whether classification works
  -- (for example an OpenRouter key without credits).
  last_success_at timestamptz,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  last_error_at timestamptz,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS inbox_reply_triage_settings_enabled_idx
  ON public.inbox_reply_triage_settings (workspace_id)
  WHERE enabled;

DROP TRIGGER IF EXISTS trg_inbox_reply_triage_settings_updated_at
  ON public.inbox_reply_triage_settings;
CREATE TRIGGER trg_inbox_reply_triage_settings_updated_at
  BEFORE UPDATE ON public.inbox_reply_triage_settings
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- Same composite key the inbox flags migration relies on; repeated so this
-- migration is safe on its own.
CREATE UNIQUE INDEX IF NOT EXISTS conversations_workspace_id_id_unique
  ON public.conversations (workspace_id, id);

-- One row per conversation: the latest answer.
CREATE TABLE IF NOT EXISTS public.conversation_reply_triage (
  conversation_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  -- The latest customer or business message when this was decided. No
  -- foreign key: a deleted message just stops matching.
  message_id uuid NOT NULL,
  -- Its created_at. The inbox hides the ! once a message newer than this is
  -- the latest one (same-second ties still match).
  message_created_at timestamptz NOT NULL,
  -- conversations.last_message_at when this was decided; the worker re-checks
  -- the conversation when it changes.
  last_message_at timestamptz NOT NULL,
  needs_reply boolean NOT NULL,
  -- Short explanation from the model, shown as the "!" tooltip.
  reason text CHECK (reason IS NULL OR char_length(reason) <= 200),
  -- NULL when no model was asked (the business wrote the latest message).
  model text,
  classified_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT conversation_reply_triage_workspace_conversation_fkey
    FOREIGN KEY (workspace_id, conversation_id)
    REFERENCES public.conversations(workspace_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS conversation_reply_triage_workspace_idx
  ON public.conversation_reply_triage (workspace_id, conversation_id);

-- The worker's work list: conversations active since p_since whose stored
-- answer is missing or was taken at another last_message_at, newest first,
-- each with its latest customer/business message (system rows ignored).
-- Filtering before the LIMIT matters: a campaign moves last_message_at on
-- many conversations, and those must not push a waiting customer message out
-- of the window.
CREATE OR REPLACE FUNCTION public.list_reply_triage_candidates(
  p_workspace_id uuid,
  p_since timestamptz,
  p_limit integer
)
RETURNS TABLE (
  conversation_id uuid,
  last_message_at timestamptz,
  metadata jsonb,
  latest_message_id uuid,
  latest_direction text,
  latest_created_at timestamptz,
  latest_updated_at timestamptz,
  previous_message_id uuid,
  previous_message_created_at timestamptz,
  previous_last_message_at timestamptz,
  previous_needs_reply boolean,
  previous_reason text,
  previous_model text,
  previous_classified_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    c.id,
    c.last_message_at,
    c.metadata,
    latest.id,
    latest.direction::text,
    latest.created_at,
    latest.updated_at,
    t.message_id,
    t.message_created_at,
    t.last_message_at,
    t.needs_reply,
    t.reason,
    t.model,
    t.classified_at
  FROM public.conversations AS c
  LEFT JOIN public.conversation_reply_triage AS t
    ON t.conversation_id = c.id
   AND t.workspace_id = c.workspace_id
  LEFT JOIN LATERAL (
    SELECT m.id, m.direction, m.created_at, m.updated_at
    FROM public.messages AS m
    WHERE m.workspace_id = c.workspace_id
      AND m.conversation_id = c.id
      AND m.direction IN ('inbound', 'outbound')
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
  ) AS latest ON true
  WHERE c.workspace_id = p_workspace_id
    AND c.last_message_at >= p_since
    AND (t.conversation_id IS NULL OR t.last_message_at IS DISTINCT FROM c.last_message_at)
  ORDER BY c.last_message_at DESC, c.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 1000);
$$;

REVOKE ALL ON FUNCTION public.list_reply_triage_candidates(uuid, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_reply_triage_candidates(uuid, timestamptz, integer)
  TO service_role;

ALTER TABLE public.inbox_reply_triage_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_reply_triage ENABLE ROW LEVEL SECURITY;

-- Service-role adapters own reads and writes; no client policies, and no
-- client grants either (as BORD-1085 does for ops tables): the reasons are
-- derived from customer messages.
REVOKE ALL ON public.inbox_reply_triage_settings FROM anon, authenticated;
REVOKE ALL ON public.conversation_reply_triage FROM anon, authenticated;
