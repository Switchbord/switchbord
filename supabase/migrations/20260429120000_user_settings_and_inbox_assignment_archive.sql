-- User settings, additive assignment, campaign filter support, and archive state.

alter table public.workspace_members
  add column if not exists first_name text,
  add column if not exists last_name text,
  add column if not exists avatar_url text,
  add column if not exists locale text not null default 'en',
  add column if not exists preferences jsonb not null default '{}'::jsonb;

comment on column public.workspace_members.first_name is 'Operator first name shown in user menus and assignment dropdowns.';
comment on column public.workspace_members.last_name is 'Operator last name shown in user menus and assignment dropdowns.';
comment on column public.workspace_members.avatar_url is 'Operator avatar image URL.';
comment on column public.workspace_members.locale is 'Operator preferred UI locale.';
comment on column public.workspace_members.preferences is 'Per-workspace user preferences such as inbox filters.';

create unique index if not exists conversations_workspace_id_id_unique
  on public.conversations (workspace_id, id);

create table if not exists public.conversation_assignees (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null,
  user_id uuid not null,
  assigned_by_user_id uuid,
  assigned_at timestamptz not null default timezone('utc', now()),
  primary key (conversation_id, user_id),
  constraint conversation_assignees_member_fk
    foreign key (workspace_id, user_id)
    references public.workspace_members(workspace_id, user_id)
    on delete cascade,
  constraint conversation_assignees_conversation_workspace_fk
    foreign key (workspace_id, conversation_id)
    references public.conversations(workspace_id, id)
    on delete cascade
);

create index if not exists conversation_assignees_workspace_user_idx
  on public.conversation_assignees (workspace_id, user_id, assigned_at desc);

create index if not exists conversation_assignees_workspace_conversation_idx
  on public.conversation_assignees (workspace_id, conversation_id);

alter table public.conversation_assignees enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'conversation_assignees'
      and policyname = 'conversation assignees workspace access'
  ) then
    create policy "conversation assignees workspace access"
      on public.conversation_assignees
      for all
      using (app.has_workspace_access(workspace_id))
      with check (app.has_workspace_access(workspace_id));
  end if;
end $$;

insert into public.conversation_assignees (workspace_id, conversation_id, user_id, assigned_at)
select workspace_id, id, assignee_user_id, coalesce(updated_at, timezone('utc', now()))
from public.conversations
where assignee_user_id is not null
on conflict (conversation_id, user_id) do nothing;

alter table public.conversations
  add column if not exists archived_at timestamptz,
  add column if not exists campaign_id uuid references public.campaigns(id) on delete set null;

create index if not exists conversations_workspace_archived_idx
  on public.conversations (workspace_id, archived_at, last_message_at desc);

create index if not exists conversations_workspace_campaign_idx
  on public.conversations (workspace_id, campaign_id, last_message_at desc)
  where campaign_id is not null;

comment on column public.conversations.archived_at is 'Archived conversations are hidden from normal inbox views until a new inbound message unarchives them.';
comment on column public.conversations.campaign_id is 'Campaign context for inbox filtering.';

-- Keep legacy closed_at rows visible in the new Archive view.
update public.conversations
set archived_at = closed_at
where archived_at is null
  and closed_at is not null;
