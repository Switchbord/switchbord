begin;

-- API key scope enum
do $$ begin
  create type public.api_key_scope as enum ('management', 'data_read', 'data_write', 'webhook');
exception when duplicate_object then null;
end $$;

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  key_prefix text not null,
  key_hash text not null,
  scope public.api_key_scope not null default 'data_read',
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  created_by uuid not null references auth.users(id)
);

-- Unique constraint on key_hash to prevent duplicates
create unique index if not exists idx_api_keys_key_hash on public.api_keys (key_hash);

-- Index for listing keys by workspace
create index if not exists idx_api_keys_workspace on public.api_keys (workspace_id, created_at desc);

-- Index for fast key validation lookups
create index if not exists idx_api_keys_hash_lookup on public.api_keys (key_hash)
  where revoked_at is null;

alter table public.api_keys enable row level security;

-- Read access: any authenticated workspace member can see keys (prefix only in app)
create policy "api key read access"
on public.api_keys
for select
to authenticated
using (app.has_workspace_access(workspace_id));

-- Write access: owner/admin can manage keys
create policy "api key management"
on public.api_keys
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

commit;
