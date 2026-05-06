-- BORD-598: Website widget public visitor sessions and message ownership
-- Adds visitor/session records for first-party website chat widget ingress
-- without exposing workspace realtime or reusing WhatsApp identifiers.

begin;

create table if not exists public.website_widget_visitors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null,
  provider text not null default 'website_widget',
  external_visitor_id text,
  display_name text,
  email text,
  metadata jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default timezone('utc', now()),
  last_seen_at timestamptz not null default timezone('utc', now()),
  constraint website_widget_visitors_channel_provider_fkey
    foreign key (channel_id, workspace_id, provider)
    references public.channels(id, workspace_id, provider)
    on delete cascade,
  constraint website_widget_visitors_provider_check
    check (provider = 'website_widget'),
  constraint website_widget_visitors_external_id_not_blank
    check (external_visitor_id is null or nullif(btrim(external_visitor_id), '') is not null)
);

create unique index if not exists website_widget_visitors_external_id_key
  on public.website_widget_visitors (workspace_id, channel_id, external_visitor_id)
  where external_visitor_id is not null;

create unique index if not exists website_widget_visitors_id_workspace_channel_key
  on public.website_widget_visitors (id, workspace_id, channel_id);

create index if not exists website_widget_visitors_workspace_channel_idx
  on public.website_widget_visitors (workspace_id, channel_id, last_seen_at desc);

create table if not exists public.website_widget_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null,
  provider text not null default 'website_widget',
  visitor_id uuid not null,
  conversation_id uuid references public.conversations(id) on delete set null,
  session_token_hash text not null,
  page_url text,
  referrer text,
  origin text,
  user_agent text,
  metadata jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default timezone('utc', now()),
  last_seen_at timestamptz not null default timezone('utc', now()),
  closed_at timestamptz,
  constraint website_widget_sessions_channel_provider_fkey
    foreign key (channel_id, workspace_id, provider)
    references public.channels(id, workspace_id, provider)
    on delete cascade,
  constraint website_widget_sessions_visitor_scope_fkey
    foreign key (visitor_id, workspace_id, channel_id)
    references public.website_widget_visitors(id, workspace_id, channel_id)
    on delete cascade,
  constraint website_widget_sessions_provider_check
    check (provider = 'website_widget'),
  constraint website_widget_sessions_token_hash_not_blank
    check (nullif(btrim(session_token_hash), '') is not null)
);

create unique index if not exists website_widget_sessions_token_hash_key
  on public.website_widget_sessions (session_token_hash);

create index if not exists website_widget_sessions_workspace_channel_idx
  on public.website_widget_sessions (workspace_id, channel_id, last_seen_at desc);

create index if not exists website_widget_sessions_conversation_idx
  on public.website_widget_sessions (workspace_id, conversation_id)
  where conversation_id is not null;

alter table public.website_widget_visitors enable row level security;
alter table public.website_widget_sessions enable row level security;

create policy "workspace members can manage website widget visitors"
on public.website_widget_visitors
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "workspace members can manage website widget sessions"
on public.website_widget_sessions
for all
to authenticated
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

comment on table public.website_widget_visitors is
  'BORD-598: Workspace-scoped website widget visitor identities, owned by server-side public widget API.';

comment on table public.website_widget_sessions is
  'BORD-598: Opaque visitor sessions for website widget public API; visitors use signed tokens, not workspace realtime.';

-- The legacy messages table enforces unique(workspace_id, client_message_id).
-- Widget browsers generate client IDs per visitor session, so scope widget IDs
-- before insert to avoid cross-session collisions/poisoning while preserving the
-- legacy unique constraint for existing WhatsApp/operator send paths.
create unique index if not exists messages_widget_client_message_key
  on public.messages (workspace_id, conversation_id, channel_id, client_message_id)
  where client_message_id is not null
    and provider_message_id like 'website_widget:%';

commit;
