-- BORD-116: Full-text message search
-- Adds tsvector column and GIN index to the messages table for full-text search
-- across message content within workspace conversations.

-- Add search_vector tsvector column to messages table
alter table public.messages
  add column if not exists search_vector tsvector;

-- Create GIN index on search_vector for fast full-text search
create index if not exists idx_messages_search_vector
  on public.messages using gin(search_vector);

-- Trigger function to auto-update search_vector from body text
create or replace function public.messages_search_vector_update()
returns trigger as $$
begin
  new.search_vector := to_tsvector('english', coalesce(new.body, ''));
  return new;
end;
$$ language plpgsql immutable;

-- Create trigger on insert/update
drop trigger if exists messages_search_vector_trigger on public.messages;
create trigger messages_search_vector_trigger
  before insert or update of body on public.messages
  for each row
  execute function public.messages_search_vector_update();

-- Backfill search_vector for existing rows
update public.messages
  set search_vector = to_tsvector('english', coalesce(body, ''))
  where search_vector is null;

comment on column public.messages.search_vector is 'BORD-116: Auto-maintained tsvector for full-text search on message body';
