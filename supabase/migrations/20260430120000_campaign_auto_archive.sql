-- Campaign auto-archive: allow campaigns to specify how many hours after sending
-- (with no inbound response) conversations should be automatically archived.

alter table public.campaigns
  add column if not exists auto_archive_after_hours integer;

comment on column public.campaigns.auto_archive_after_hours is
  'If set, conversations linked to this campaign with no inbound response are auto-archived after this many hours. NULL = never auto-archive.';

-- Index to efficiently find conversations eligible for auto-archive sweep
create index if not exists conversations_campaign_unresponded_idx
  on public.conversations (campaign_id, last_message_at desc)
  where archived_at is null
    and campaign_id is not null;

-- PostgreSQL function that archives unreplied campaign conversations.
-- Called by the worker sweep every 15 minutes.
create or replace function app.auto_archive_campaign_conversations()
returns integer
language plpgsql
security definer
as $$
declare
  archived_count integer;
begin
  update public.conversations c
  set archived_at = now()
  from public.campaigns ca
  where c.campaign_id = ca.id
    and c.archived_at is null
    and ca.auto_archive_after_hours is not null
    and c.last_message_at < now() - (ca.auto_archive_after_hours * interval '1 hour')
    and not exists (
      select 1
      from public.messages m
      where m.conversation_id = c.id
        and m.direction = 'inbound'
    );

  get diagnostics archived_count = row_count;
  return archived_count;
end;
$$;
