begin;

create table if not exists public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null,
  role public.member_role not null default 'agent',
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked', 'expired')),
  invited_by_user_id uuid,
  accepted_by_user_id uuid,
  expires_at timestamptz,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create trigger trg_workspace_invites_updated_at
before update on public.workspace_invites
for each row execute function app.set_updated_at();

create unique index if not exists idx_workspace_invites_pending_email
  on public.workspace_invites (workspace_id, lower(email))
  where status = 'pending';

create index if not exists idx_workspace_invites_workspace_status
  on public.workspace_invites (workspace_id, status, created_at desc);

alter table public.workspace_invites enable row level security;

create policy "workspace invite access"
on public.workspace_invites
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create policy "workspace invite management"
on public.workspace_invites
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

commit;
