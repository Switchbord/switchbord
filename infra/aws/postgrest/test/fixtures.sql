-- Synthetic fixtures for the PostgREST bridge parity tests (BORD-1108). LOCAL HARNESS ONLY.
-- Loaded as `postgres` into the T1 harness database (supabase/verification/pg-harness).
-- No production data: names are placeholders, owners are fixed fictional UUIDs.
begin;

drop table if exists public.bridge_parity_people, public.bridge_parity_teams,
    public.bridge_parity_items, public.bridge_parity_notes, public.bridge_parity_bulk cascade;
drop function if exists public.bridge_parity_sum(integer, integer);
drop function if exists public.bridge_parity_items_by_tag(text);

create table public.bridge_parity_teams (
    id bigint primary key,
    name text not null
);

-- Two foreign keys to the same table: an unhinted embed is ambiguous (PGRST201, HTTP 300).
create table public.bridge_parity_people (
    id bigint primary key,
    name text not null,
    team_id bigint not null references public.bridge_parity_teams (id),
    mentor_team_id bigint references public.bridge_parity_teams (id),
    note text
);

create table public.bridge_parity_items (
    id bigint primary key,
    sku text not null unique,
    qty integer not null default 0,
    tag text
);

-- RLS through auth.uid(), which reads request.jwt.claims (C1).
create table public.bridge_parity_notes (
    id bigint primary key,
    owner uuid not null default auth.uid(),
    body text not null
);
alter table public.bridge_parity_notes enable row level security;
create policy bridge_parity_notes_owner on public.bridge_parity_notes
    for all to authenticated
    using (owner = auth.uid())
    with check (owner = auth.uid());

-- Read-only, large enough for gzip (>= 1 KB) and for count/Range tests.
create table public.bridge_parity_bulk (
    id integer primary key,
    label text not null
);
insert into public.bridge_parity_bulk (id, label)
select g, 'bulk-label-' || lpad(g::text, 4, '0') from generate_series(1, 200) as g;

create function public.bridge_parity_sum(a integer, b integer) returns integer
    language sql immutable as $$ select a + b $$;

create function public.bridge_parity_items_by_tag(p_tag text)
    returns setof public.bridge_parity_items
    language sql stable as $$ select * from public.bridge_parity_items where tag = p_tag order by id $$;

revoke all on public.bridge_parity_teams, public.bridge_parity_people, public.bridge_parity_items,
    public.bridge_parity_notes, public.bridge_parity_bulk from anon;
grant select, insert, update, delete on public.bridge_parity_teams, public.bridge_parity_people,
    public.bridge_parity_items, public.bridge_parity_notes, public.bridge_parity_bulk
    to authenticated, service_role;
-- EXECUTE stays granted to PUBLIC (the PostgreSQL default) on purpose: a token that reaches
-- any role at all can call bridge_parity_sum, which makes role escalation visible.
grant execute on function public.bridge_parity_sum(integer, integer),
    public.bridge_parity_items_by_tag(text) to authenticated, service_role;

commit;

analyze public.bridge_parity_bulk;
notify pgrst, 'reload schema';
