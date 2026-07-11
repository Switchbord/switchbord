-- GB-Agent: per-call GBCA generation timeout + outbox retry cap (BORD-922).
--
-- Adds two columns to gb_agent_workspace_settings:
--   * proactive_draft_generation_timeout_seconds — per-call hard ceiling for
--     the connector.draft_run connector call.  Default 300 (5 minutes).  The
--     worker uses this as the AbortController timeout for the GBCA HTTPS
--     request so a stuck GBCA generation can never hold the violet "thinking"
--     cell open indefinitely.  When the ceiling fires the worker outbox
--     retries the connector.proactive_draft job (up to
--     proactive_draft_generation_max_retries times) and then dead-letters.
--   * proactive_draft_generation_max_retries — how many times the OUTBOX
--     retries a `connector.proactive_draft` job that errored before sending
--     it to dead-letter.  Default 3 (1 initial attempt + 3 retries = 4 wall
--     clock attempts; the worker outbox layer counts the initial attempt
--     inside `max_attempts` so the actual retries == maxRetries).
--
-- Both columns are additive and default-on so existing workspaces continue to
-- work without configuration; operators tune them from the GB-Agent settings
-- panel once they observe hung generations in their inbox.

begin;

alter table public.gb_agent_workspace_settings
  add column if not exists proactive_draft_generation_timeout_seconds integer not null default 300
    check (proactive_draft_generation_timeout_seconds between 30 and 600);

alter table public.gb_agent_workspace_settings
  add column if not exists proactive_draft_generation_max_retries integer not null default 3
    check (proactive_draft_generation_max_retries between 0 and 6);

comment on column public.gb_agent_workspace_settings.proactive_draft_generation_timeout_seconds is
  'BORD-922: per-call hard ceiling (seconds) for one GBCA /api/agent/draft-run generation attempt (the playground-style draft.generate action). When the connector call does not return within this many seconds the AbortController destroys the socket and the outbox retry mechanism fires (up to proactive_draft_generation_max_retries). Default 300. Range 30-600.';

comment on column public.gb_agent_workspace_settings.proactive_draft_generation_max_retries is
  'BORD-922: how many times the OUTBOX retries a connector.proactive_draft job that errored before sending it to dead-letter. Default 3. Range 0-6.';

commit;
