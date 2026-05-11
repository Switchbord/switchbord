-- Conversation review requests: persistent audit of who requested review and who closed it.

create table if not exists public.conversation_review_requests (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  assigned_by     uuid not null,
  assigned_at     timestamptz not null default timezone('utc', now()),
  closed_by       uuid null,
  closed_at       timestamptz null,
  note_id         uuid null references public.conversation_notes(id) on delete set null,
  created_at      timestamptz not null default timezone('utc', now()),
  updated_at      timestamptz null,
  constraint conversation_review_requests_assigned_member_fk
    foreign key (workspace_id, assigned_by)
    references public.workspace_members(workspace_id, user_id)
    on delete restrict,
  constraint conversation_review_requests_closed_member_fk
    foreign key (workspace_id, closed_by)
    references public.workspace_members(workspace_id, user_id)
    on delete restrict,
  constraint conversation_review_requests_conversation_workspace_fk
    foreign key (workspace_id, conversation_id)
    references public.conversations(workspace_id, id)
    on delete cascade,
  constraint conversation_review_requests_closed_pair_check
    check ((closed_by is null and closed_at is null) or (closed_by is not null and closed_at is not null))
);

create unique index if not exists conversation_review_requests_one_open_idx
  on public.conversation_review_requests (workspace_id, conversation_id)
  where closed_at is null;

create index if not exists conversation_review_requests_workspace_open_idx
  on public.conversation_review_requests (workspace_id, assigned_at desc)
  where closed_at is null;

create index if not exists conversation_review_requests_workspace_closed_idx
  on public.conversation_review_requests (workspace_id, closed_at desc)
  where closed_at is not null;

drop trigger if exists conversation_review_requests_updated_at on public.conversation_review_requests;
create trigger conversation_review_requests_updated_at
  before update on public.conversation_review_requests
  for each row
  execute function app.set_updated_at();

alter table public.conversation_review_requests enable row level security;

-- Writes intentionally remain service-route-only. The authenticated role can read
-- workspace rows, but direct client inserts/updates/deletes would let operators
-- tamper with audit fields that RLS cannot make column-immutable.

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'conversation_review_requests'
      and policyname = 'conversation review requests workspace read'
  ) then
    create policy "conversation review requests workspace read"
      on public.conversation_review_requests
      for select
      using (app.has_workspace_access(workspace_id));
  end if;

end $$;

comment on table public.conversation_review_requests is 'Tracks active and closed conversation review requests, including who requested review, who closed it, and the close-note reference.';
