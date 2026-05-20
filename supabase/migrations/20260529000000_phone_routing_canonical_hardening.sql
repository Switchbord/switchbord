-- BORD-720: Canonical phone-number identity source hardening (Option B)
--
-- Canonical identity/routing source:
--   public.phone_number_routing (phone_number_id -> workspace_id + channel_id)
--
-- Compatibility for existing outbound path:
--   channels.phone_number_id remains the send-time field for now,
--   but is kept synchronized for active Meta rows.

-- 0) Normalize pre-existing routing shape: keep at most one ACTIVE routing row per channel.
with ranked_active as (
  select
    id,
    row_number() over (
      partition by channel_id
      order by updated_at desc nulls last, created_at desc nulls last, id desc
    ) as rn
  from public.phone_number_routing
  where is_active = true
)
update public.phone_number_routing r
   set is_active = false,
       updated_at = timezone('utc', now())
  from ranked_active ra
 where r.id = ra.id
   and ra.rn > 1;

-- 1) Backfill canonical routing rows for SAFE channels only:
--    - Meta provider
--    - numeric phone_number_id
--    - phone_number_id appears exactly once across Meta channels
--
-- NOTE: This intentionally avoids ambiguous duplicate phone IDs so we can
-- harden invariants without cross-tenant reassignment risk in a single slice.
-- Remaining ambiguous rows are handled by follow-up data cleanup tickets.
with meta_numeric_channels as (
  select
    c.id,
    c.workspace_id,
    c.phone_number_id,
    c.waba_id,
    c.phone_number_e164,
    c.is_active
  from public.channels c
  where c.provider = 'meta_whatsapp_cloud'
    and c.phone_number_id is not null
    and c.phone_number_id ~ '^[0-9]+$'
), safe_phone_ids as (
  select phone_number_id
  from meta_numeric_channels
  group by phone_number_id
  having count(*) = 1
), safe_channels as (
  select m.*
  from meta_numeric_channels m
  join safe_phone_ids s using (phone_number_id)
)
insert into public.phone_number_routing (
  phone_number_id,
  workspace_id,
  channel_id,
  waba_id,
  display_phone_number,
  is_active
)
select
  s.phone_number_id,
  s.workspace_id,
  s.id as channel_id,
  s.waba_id,
  s.phone_number_e164 as display_phone_number,
  coalesce(s.is_active, true)
from safe_channels s
where not exists (
  select 1
  from public.phone_number_routing r
  where r.channel_id = s.id
)
on conflict (phone_number_id)
do update
   set workspace_id = excluded.workspace_id,
       channel_id = excluded.channel_id,
       waba_id = excluded.waba_id,
       display_phone_number = excluded.display_phone_number,
       is_active = excluded.is_active,
       updated_at = timezone('utc', now());

-- 2) For ACTIVE canonical rows, synchronize compatibility fields on channels.
update public.channels c
   set phone_number_id = r.phone_number_id,
       waba_id = coalesce(r.waba_id, c.waba_id),
       phone_number_e164 = coalesce(r.display_phone_number, c.phone_number_e164),
       updated_at = timezone('utc', now())
  from public.phone_number_routing r
 where r.is_active = true
   and c.id = r.channel_id
   and c.workspace_id = r.workspace_id
   and c.provider = 'meta_whatsapp_cloud'
   and (
     c.phone_number_id is distinct from r.phone_number_id
     or c.waba_id is distinct from coalesce(r.waba_id, c.waba_id)
     or c.phone_number_e164 is distinct from coalesce(r.display_phone_number, c.phone_number_e164)
   );

-- 3) Harden routing format and active uniqueness.
alter table public.phone_number_routing
  drop constraint if exists phone_number_routing_phone_number_id_format;

alter table public.phone_number_routing
  add constraint phone_number_routing_phone_number_id_format
  check (phone_number_id ~ '^[0-9]+$') not valid;

alter table public.phone_number_routing
  validate constraint phone_number_routing_phone_number_id_format;

create unique index if not exists idx_phone_number_routing_active_channel_unique
  on public.phone_number_routing(channel_id)
  where is_active = true;

-- 4) Enforce canonical consistency on ACTIVE routing writes.
create or replace function public.enforce_active_phone_routing_consistency()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  channel_workspace_id uuid;
  channel_provider text;
  channel_phone_number_id text;
begin
  if new.phone_number_id is null or btrim(new.phone_number_id) !~ '^[0-9]+$' then
    raise exception 'phone_number_routing requires numeric phone_number_id'
      using errcode = '23514';
  end if;

  new.phone_number_id := btrim(new.phone_number_id);

  select c.workspace_id, c.provider, c.phone_number_id
    into channel_workspace_id, channel_provider, channel_phone_number_id
  from public.channels c
  where c.id = new.channel_id;

  if channel_workspace_id is null then
    raise exception 'phone_number_routing references missing channel_id=%', new.channel_id
      using errcode = '23503';
  end if;

  if new.is_active then
    if channel_provider <> 'meta_whatsapp_cloud' then
      raise exception 'active phone_number_routing row must reference meta_whatsapp_cloud channel'
        using errcode = '23514';
    end if;

    if channel_workspace_id is distinct from new.workspace_id then
      raise exception 'active phone_number_routing workspace/channel mismatch'
        using errcode = '23514';
    end if;

    if channel_phone_number_id is distinct from new.phone_number_id then
      raise exception 'active phone_number_routing phone/channel mismatch'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

comment on function public.enforce_active_phone_routing_consistency() is
  'BORD-720: Validates active routing rows against referenced Meta channel ownership and phone identity.';

drop trigger if exists trg_enforce_active_phone_routing_consistency on public.phone_number_routing;

create trigger trg_enforce_active_phone_routing_consistency
before insert or update of workspace_id, channel_id, phone_number_id, is_active
on public.phone_number_routing
for each row
execute function public.enforce_active_phone_routing_consistency();

-- 5) DB-level sync from channels -> canonical routing for Meta channels.
create or replace function public.sync_phone_routing_from_meta_channel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  conflict_workspace_id uuid;
  conflict_channel_id uuid;
begin
  if new.provider <> 'meta_whatsapp_cloud' then
    return new;
  end if;

  -- If the channel no longer has a numeric Meta phone id, deactivate active routing rows.
  if new.phone_number_id is null or btrim(new.phone_number_id) !~ '^[0-9]+$' then
    update public.phone_number_routing
       set is_active = false,
           updated_at = timezone('utc', now())
     where channel_id = new.id
       and is_active = true;
    return new;
  end if;

  new.phone_number_id := btrim(new.phone_number_id);

  -- Do not allow an active phone claim to be stolen across workspace/channel.
  select r.workspace_id, r.channel_id
    into conflict_workspace_id, conflict_channel_id
  from public.phone_number_routing r
  where r.phone_number_id = new.phone_number_id
    and r.is_active = true
  limit 1;

  if conflict_workspace_id is not null
     and (conflict_workspace_id is distinct from new.workspace_id
          or conflict_channel_id is distinct from new.id) then
    raise exception 'active routing conflict for phone_number_id=%', new.phone_number_id
      using errcode = '23505';
  end if;

  -- A channel can only have one active routing row.
  update public.phone_number_routing
     set is_active = false,
         updated_at = timezone('utc', now())
   where channel_id = new.id
     and phone_number_id is distinct from new.phone_number_id
     and is_active = true;

  insert into public.phone_number_routing (
    phone_number_id,
    workspace_id,
    channel_id,
    waba_id,
    display_phone_number,
    is_active
  )
  values (
    new.phone_number_id,
    new.workspace_id,
    new.id,
    new.waba_id,
    new.phone_number_e164,
    coalesce(new.is_active, true)
  )
  on conflict (phone_number_id)
  do update
     set workspace_id = excluded.workspace_id,
         channel_id = excluded.channel_id,
         waba_id = excluded.waba_id,
         display_phone_number = excluded.display_phone_number,
         is_active = excluded.is_active,
         updated_at = timezone('utc', now());

  return new;
end;
$$;

comment on function public.sync_phone_routing_from_meta_channel() is
  'BORD-720: Synchronizes canonical phone_number_routing from Meta channel writes and deactivates stale channel-owned routes.';

drop trigger if exists trg_sync_phone_routing_from_meta_channel on public.channels;

create trigger trg_sync_phone_routing_from_meta_channel
after insert or update of workspace_id, provider, phone_number_id, waba_id, phone_number_e164, is_active
on public.channels
for each row
execute function public.sync_phone_routing_from_meta_channel();

comment on table public.phone_number_routing is
  'BORD-720 Option B canonical source: Meta phone_number_id ownership and webhook routing map by workspace/channel.';

comment on column public.channels.phone_number_id is
  'Compatibility mirror for current outbound send path; canonical ownership lives in phone_number_routing (BORD-720 Option B).';

comment on column public.channels.phone_number_e164 is
  'Compatibility mirror of display phone from canonical phone_number_routing rows (BORD-720 Option B).';
