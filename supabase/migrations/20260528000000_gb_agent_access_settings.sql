-- BORD-735 PR1: GB-Agent workspace settings and per-user access allowlist foundation.

begin;

create table if not exists public.gb_agent_workspace_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  enabled boolean not null default false,
  mode_draft_reply_enabled boolean not null default true,
  mode_draft_with_me_enabled boolean not null default false,
  mode_human_review_preview_enabled boolean not null default false,
  access_mode text not null default 'all_members',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  updated_by uuid null,
  constraint gb_agent_workspace_settings_access_mode_check
    check (access_mode in ('all_members', 'allowlist')),
  constraint gb_agent_workspace_settings_updated_by_member_fkey
    foreign key (workspace_id, updated_by)
    references public.workspace_members(workspace_id, user_id)
    on delete set null (updated_by)
);

comment on table public.gb_agent_workspace_settings is
  'Workspace-scoped GB-Agent enablement, mode gates, and access-mode settings. Service routes own writes; authenticated users can only read within their workspace.';
comment on column public.gb_agent_workspace_settings.updated_by is
  'Nullable workspace member who last changed GB-Agent access settings. Composite FK uses MATCH SIMPLE so null updated_by is allowed and ON DELETE SET NULL targets only the audit pointer.';

create index if not exists gb_agent_workspace_settings_enabled_idx
  on public.gb_agent_workspace_settings (workspace_id)
  where enabled;

create index if not exists gb_agent_workspace_settings_updated_by_idx
  on public.gb_agent_workspace_settings (updated_by)
  where updated_by is not null;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'trg_gb_agent_workspace_settings_updated_at'
  ) then
    create trigger trg_gb_agent_workspace_settings_updated_at
      before update on public.gb_agent_workspace_settings
      for each row execute function app.set_updated_at();
  end if;
end $$;

alter table public.gb_agent_workspace_settings enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'gb_agent_workspace_settings'
      and policyname = 'gb_agent_workspace_settings workspace select'
  ) then
    execute '
      create policy "gb_agent_workspace_settings workspace select"
      on public.gb_agent_workspace_settings
      for select
      to authenticated
      using (app.has_workspace_access(workspace_id))
    ';
  end if;
end $$;

create table if not exists public.gb_agent_user_access (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null,
  created_at timestamptz not null default timezone('utc', now()),
  created_by uuid null,
  primary key (workspace_id, user_id),
  constraint gb_agent_user_access_member_fkey
    foreign key (workspace_id, user_id)
    references public.workspace_members(workspace_id, user_id)
    on delete cascade,
  constraint gb_agent_user_access_created_by_member_fkey
    foreign key (workspace_id, created_by)
    references public.workspace_members(workspace_id, user_id)
    on delete set null (created_by)
);

comment on table public.gb_agent_user_access is
  'Workspace-scoped per-user GB-Agent allowlist entries. Rows are only consulted when gb_agent_workspace_settings.access_mode = allowlist.';
comment on column public.gb_agent_user_access.created_by is
  'Nullable workspace member who added the allowlist row. Composite FK uses MATCH SIMPLE so null created_by is allowed and ON DELETE SET NULL targets only the audit pointer.';

create index if not exists gb_agent_user_access_workspace_created_at_idx
  on public.gb_agent_user_access (workspace_id, created_at desc);

create index if not exists gb_agent_user_access_user_workspace_idx
  on public.gb_agent_user_access (user_id, workspace_id);

create index if not exists gb_agent_user_access_created_by_idx
  on public.gb_agent_user_access (created_by)
  where created_by is not null;

alter table public.gb_agent_user_access enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'gb_agent_user_access'
      and policyname = 'gb_agent_user_access workspace select'
  ) then
    execute '
      create policy "gb_agent_user_access workspace select"
      on public.gb_agent_user_access
      for select
      to authenticated
      using (app.has_workspace_access(workspace_id))
    ';
  end if;
end $$;

commit;
