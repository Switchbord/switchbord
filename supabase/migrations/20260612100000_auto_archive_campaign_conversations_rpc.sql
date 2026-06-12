begin;

-- BORD-833: the worker's auto-archive sweep calls
-- rpc("auto_archive_campaign_conversations"), which PostgREST resolves as
-- public.auto_archive_campaign_conversations(). The original migration
-- (20260430120000_campaign_auto_archive.sql) created the function in the `app`
-- schema instead, which PostgREST does not expose — so every sweep tick failed
-- with "Could not find the function public.auto_archive_campaign_conversations
-- without parameters in the schema cache" (PGRST202).
--
-- This migration recreates the function under `public` with the zero-arg
-- signature the worker calls, hardened to repo conventions:
--   * security definer with pinned search_path = public, pg_temp
--     (all objects schema-qualified anyway);
--   * workspace-safe: the campaign join also matches workspace_id, and the
--     inbound-message check is scoped to the conversation's workspace;
--   * bounded: at most 500 conversations per call (the worker runs every
--     15 minutes, so backlogs drain quickly without long row locks);
--   * concurrency-safe: FOR UPDATE SKIP LOCKED so overlapping sweeps from
--     multiple worker replicas never double-touch or block on a row;
--   * execute is revoked from public/anon/authenticated and granted only to
--     service_role (the worker uses the admin client).
--
-- Semantics (unchanged from the original app.* version): archive conversations
-- linked to a campaign that has auto_archive_after_hours set, whose
-- last_message_at is older than that window, and which never received an
-- inbound message. Returns the number of conversations archived. Idempotent:
-- archived rows have archived_at set and are excluded on the next run.

create or replace function public.auto_archive_campaign_conversations()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := timezone('utc', now());
  v_archived integer := 0;
begin
  with eligible as (
    select c.id
    from public.conversations c
    join public.campaigns ca
      on ca.id = c.campaign_id
     and ca.workspace_id = c.workspace_id
    where c.archived_at is null
      and ca.auto_archive_after_hours is not null
      and c.last_message_at < v_now - (ca.auto_archive_after_hours * interval '1 hour')
      and not exists (
        select 1
        from public.messages m
        where m.conversation_id = c.id
          and m.workspace_id = c.workspace_id
          and m.direction = 'inbound'
      )
    order by c.last_message_at asc
    limit 500
    for update of c skip locked
  ),
  archived as (
    update public.conversations c
    set archived_at = v_now
    from eligible
    where c.id = eligible.id
    returning c.id
  )
  select count(*)::integer into v_archived from archived;

  return v_archived;
end;
$$;

comment on function public.auto_archive_campaign_conversations() is
  'BORD-833: archives campaign-linked conversations with no inbound reply once the campaign''s auto_archive_after_hours window has elapsed. Bounded to 500 rows per call; called by the worker sweep every 15 minutes. Returns the number of conversations archived.';

-- Drop the unreachable app-schema version so there is a single source of
-- truth. PostgREST never exposed it, and nothing else references it.
drop function if exists app.auto_archive_campaign_conversations();

revoke all on function public.auto_archive_campaign_conversations() from public, anon, authenticated;
grant execute on function public.auto_archive_campaign_conversations() to service_role;

commit;
