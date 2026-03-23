begin;

create or replace function app.has_workspace_access(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = auth.uid()
  );
$$;

create or replace function app.has_workspace_role(
  target_workspace_id uuid,
  allowed_roles public.member_role[]
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = auth.uid()
      and wm.role = any(allowed_roles)
  );
$$;

revoke all on function app.has_workspace_access(uuid) from public;
revoke all on function app.has_workspace_role(uuid, public.member_role[]) from public;
grant execute on function app.has_workspace_access(uuid) to authenticated;
grant execute on function app.has_workspace_role(uuid, public.member_role[]) to authenticated;

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.channels enable row level security;
alter table public.tags enable row level security;
alter table public.contacts enable row level security;
alter table public.contact_tag_links enable row level security;
alter table public.templates enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.message_events enable row level security;
alter table public.journeys enable row level security;
alter table public.campaigns enable row level security;
alter table public.campaign_recipients enable row level security;
alter table public.webhook_events enable row level security;
alter table public.outbox_jobs enable row level security;
alter table public.audit_logs enable row level security;

create policy "workspace members can read workspaces"
on public.workspaces
for select
to authenticated
using (app.has_workspace_access(id));

create policy "workspace owners and admins can update workspaces"
on public.workspaces
for update
to authenticated
using (app.has_workspace_role(id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(id, array['owner'::public.member_role, 'admin'::public.member_role]));

create policy "workspace members can read workspace_members"
on public.workspace_members
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create policy "workspace owners and admins can manage workspace_members"
on public.workspace_members
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

create policy "channels workspace access"
on public.channels
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "tags workspace access"
on public.tags
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "contacts workspace access"
on public.contacts
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "contact_tag_links workspace access"
on public.contact_tag_links
for all
to authenticated
using (
  exists (
    select 1
    from public.contacts c
    where c.id = contact_id
      and app.has_workspace_access(c.workspace_id)
  )
)
with check (
  exists (
    select 1
    from public.contacts c
    where c.id = contact_id
      and app.has_workspace_access(c.workspace_id)
  )
);

create policy "templates workspace access"
on public.templates
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "conversations workspace access"
on public.conversations
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "messages workspace access"
on public.messages
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "message_events workspace access"
on public.message_events
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "journeys workspace access"
on public.journeys
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "campaigns workspace access"
on public.campaigns
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "campaign_recipients workspace access"
on public.campaign_recipients
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "webhook_events workspace access"
on public.webhook_events
for all
to authenticated
using (workspace_id is not null and app.has_workspace_access(workspace_id))
with check (workspace_id is not null and app.has_workspace_access(workspace_id));

create policy "outbox_jobs workspace access"
on public.outbox_jobs
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "audit_logs workspace access"
on public.audit_logs
for select
to authenticated
using (workspace_id is not null and app.has_workspace_access(workspace_id));

commit;
