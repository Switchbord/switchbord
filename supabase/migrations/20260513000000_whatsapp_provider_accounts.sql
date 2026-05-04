-- BORD-579: provider-account / WABA foundation for future multi-WABA credential scoping.
-- Runtime sends still resolve the existing workspace-scoped meta-access-token.

begin;

create table if not exists public.whatsapp_provider_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null default 'meta_whatsapp_cloud' check (provider = 'meta_whatsapp_cloud'),
  waba_id text not null check (length(btrim(waba_id)) > 0),
  display_name text,
  -- Public foundation pointer only: do not FK to app_private.workspace_secret_bindings.
  -- Today this remains the workspace-level runtime token kind; later waves can add scoped bindings.
  credential_secret_kind text default 'meta-access-token',
  is_default boolean not null default false,
  is_active boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

comment on table public.whatsapp_provider_accounts is
  'Workspace-scoped WhatsApp provider accounts keyed by WABA. Foundation for future multi-WABA credential/template/MM API scoping.';
comment on column public.whatsapp_provider_accounts.credential_secret_kind is
  'Current workspace-level secret kind used for this provider account. Plaintext remains in Vault/app_private; this is not a secret binding FK.';
comment on column public.whatsapp_provider_accounts.is_default is
  'At most one default provider account per workspace/provider. Does not change runtime send token resolution yet.';

create unique index if not exists whatsapp_provider_accounts_workspace_provider_waba_idx
  on public.whatsapp_provider_accounts (workspace_id, provider, waba_id);

create unique index if not exists whatsapp_provider_accounts_default_one_idx
  on public.whatsapp_provider_accounts (workspace_id, provider)
  where is_default;

create index if not exists whatsapp_provider_accounts_workspace_active_idx
  on public.whatsapp_provider_accounts (workspace_id, provider, is_active);

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'trg_whatsapp_provider_accounts_updated_at'
  ) then
    create trigger trg_whatsapp_provider_accounts_updated_at
      before update on public.whatsapp_provider_accounts
      for each row execute function app.set_updated_at();
  end if;
end $$;

alter table public.whatsapp_provider_accounts enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'whatsapp_provider_accounts'
      and policyname = 'whatsapp_provider_accounts workspace access'
  ) then
    execute '
      create policy "whatsapp_provider_accounts workspace access"
      on public.whatsapp_provider_accounts
      for all
      to authenticated
      using (app.has_workspace_access(workspace_id))
      with check (app.has_workspace_access(workspace_id))
    ';
  end if;
end $$;

alter table public.channels
  add column if not exists provider_account_id uuid;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'channels_provider_account_id_fkey'
      and conrelid = 'public.channels'::regclass
  ) then
    alter table public.channels
      add constraint channels_provider_account_id_fkey
      foreign key (provider_account_id)
      references public.whatsapp_provider_accounts(id)
      on delete set null;
  end if;
end $$;

create index if not exists channels_provider_account_id_idx
  on public.channels (provider_account_id);

comment on column public.channels.provider_account_id is
  'Nullable WABA/provider-account link. Channels remain WhatsApp phone-number senders; multiple channels under one WABA can share this account.';

with channel_wabas as (
  select
    c.workspace_id,
    c.provider,
    c.waba_id,
    (array_agg(nullif(btrim(c.display_name), '') order by c.created_at asc)
      filter (where nullif(btrim(c.display_name), '') is not null))[1] as display_name,
    bool_or(c.is_active) as is_active
  from public.channels c
  where nullif(btrim(c.waba_id), '') is not null
  group by c.workspace_id, c.provider, c.waba_id
)
insert into public.whatsapp_provider_accounts (
  workspace_id,
  provider,
  waba_id,
  display_name,
  credential_secret_kind,
  is_default,
  is_active
)
select
  workspace_id,
  provider,
  waba_id,
  display_name,
  'meta-access-token',
  false,
  is_active
from channel_wabas
on conflict (workspace_id, provider, waba_id) do update
set
  display_name = coalesce(public.whatsapp_provider_accounts.display_name, excluded.display_name),
  is_active = public.whatsapp_provider_accounts.is_active or excluded.is_active;

with preferred as (
  select distinct on (c.workspace_id, c.provider)
    wpa.id,
    c.workspace_id,
    c.provider
  from public.channels c
  join public.whatsapp_provider_accounts wpa
    on wpa.workspace_id = c.workspace_id
   and wpa.provider = c.provider
   and wpa.waba_id = c.waba_id
  left join public.workspaces w on w.id = c.workspace_id
  where nullif(btrim(c.waba_id), '') is not null
  order by
    c.workspace_id,
    c.provider,
    case when w.metadata->>'activeChannelId' = c.id::text then 0 else 1 end,
    case when c.is_active then 0 else 1 end,
    c.created_at asc
),
missing_defaults as (
  select p.id
  from preferred p
  where not exists (
    select 1
    from public.whatsapp_provider_accounts existing
    where existing.workspace_id = p.workspace_id
      and existing.provider = p.provider
      and existing.is_default
  )
)
update public.whatsapp_provider_accounts wpa
set is_default = true
from missing_defaults md
where wpa.id = md.id;

update public.channels c
set provider_account_id = wpa.id
from public.whatsapp_provider_accounts wpa
where c.provider_account_id is distinct from wpa.id
  and c.workspace_id = wpa.workspace_id
  and c.provider = wpa.provider
  and c.waba_id = wpa.waba_id;

commit;
