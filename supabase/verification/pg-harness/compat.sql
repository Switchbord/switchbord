-- BORD-1087 (T1): platform objects production has that the Supabase Postgres image does not create
-- on its own and that the migration chain assumes. Applied as supabase_admin on the throwaway
-- harness container only (never on production). Synthetic definitions, no data.

-- The Supabase CLI migration ledger, in the shape production has (CLI ≥ 2.x adds created_by,
-- idempotency_key and rollback).
create schema if not exists supabase_migrations authorization postgres;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[],
  name text,
  created_by text,
  idempotency_key text unique,
  rollback text[]
);
alter table supabase_migrations.schema_migrations owner to postgres;

-- Supabase Realtime creates these from its own service migrations, not the Postgres image.
-- Shape copied from the production catalogue (partitioned by inserted_at, owner
-- supabase_realtime_admin, RLS on). 20260511000000 adds a policy on realtime.messages.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'supabase_realtime_admin') then
    create role supabase_realtime_admin nologin noinherit;
  end if;
end $$;
grant supabase_realtime_admin to postgres;
create schema if not exists realtime;
grant usage on schema realtime to postgres, anon, authenticated, service_role;

create table if not exists realtime.messages (
  topic text not null,
  extension text not null,
  payload jsonb,
  event text,
  private boolean default false,
  updated_at timestamp without time zone default timezone('utc'::text, clock_timestamp()) not null,
  inserted_at timestamp without time zone default timezone('utc'::text, clock_timestamp()) not null,
  id uuid default gen_random_uuid() not null,
  binary_payload bytea,
  skip_broadcast boolean default false not null,
  expires_at timestamp without time zone,
  constraint messages_pkey primary key (id, inserted_at)
) partition by range (inserted_at);
alter table realtime.messages owner to supabase_realtime_admin;
alter table realtime.messages enable row level security;

create or replace function realtime.topic() returns text
language sql stable
as $$
select nullif(current_setting('realtime.topic', true), '')::text;
$$;
alter function realtime.topic() owner to supabase_realtime_admin;
grant execute on function realtime.topic() to postgres, anon, authenticated, service_role;
