-- BORD: Prevent cross-workspace phone_number_routing steals under concurrent channel discovery.
--
-- The channels -> phone_number_routing sync trigger previously used
-- `ON CONFLICT (phone_number_id) DO UPDATE`. Under READ COMMITTED, two first
-- discoveries for the same Meta phone number in different workspaces could both
-- miss a not-yet-committed route; the loser would then wait on the unique key
-- and update the winner's route after it committed. That can silently reassign
-- canonical webhook routing. Serialize by phone_number_id and reject workspace
-- reassignment at the DB layer.

begin;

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

  -- Serialize direct routing writes with the channels sync trigger for the same
  -- Meta phone id. This closes READ COMMITTED races before the unique conflict
  -- handler can observe/update a row created by another transaction.
  perform pg_advisory_xact_lock(
    hashtextextended('phone_number_routing:' || new.phone_number_id, 0)
  );

  -- Canonical phone ownership must not move across workspaces via app/trigger
  -- upserts. Cross-workspace corrections require an explicit data migration.
  if tg_op = 'UPDATE' then
    if old.workspace_id is distinct from new.workspace_id then
      raise exception 'phone_number_routing workspace reassignment forbidden for phone_number_id=%', new.phone_number_id
        using errcode = '23505';
    end if;
  end if;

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
  'BORD-720 + cross-workspace race guard: validates active routing rows against referenced Meta channel ownership and prevents app/trigger workspace reassignment.';

create or replace function public.sync_phone_routing_from_meta_channel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  conflict_workspace_id uuid;
  conflict_channel_id uuid;
  conflict_is_active boolean;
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

  -- Serialize all trigger syncs for one phone id so concurrent first discovery
  -- cannot resolve the unique conflict by overwriting another workspace's newly
  -- committed route.
  perform pg_advisory_xact_lock(
    hashtextextended('phone_number_routing:' || new.phone_number_id, 0)
  );

  -- Lock any existing row, active or inactive. The phone_number_id constraint is
  -- global, so inactive rows are still ownership records and must be checked
  -- before the ON CONFLICT update path can touch them.
  select r.workspace_id, r.channel_id, r.is_active
    into conflict_workspace_id, conflict_channel_id, conflict_is_active
  from public.phone_number_routing r
  where r.phone_number_id = new.phone_number_id
  for update;

  if conflict_workspace_id is not null
     and conflict_workspace_id is distinct from new.workspace_id then
    raise exception 'routing workspace conflict for phone_number_id=%', new.phone_number_id
      using errcode = '23505';
  end if;

  if conflict_workspace_id is not null
     and conflict_is_active
     and conflict_channel_id is distinct from new.id then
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
         updated_at = timezone('utc', now())
   where public.phone_number_routing.workspace_id = excluded.workspace_id
     and (
       public.phone_number_routing.channel_id = excluded.channel_id
       or public.phone_number_routing.is_active = false
     );

  return new;
end;
$$;

comment on function public.sync_phone_routing_from_meta_channel() is
  'BORD-720 + cross-workspace race guard: synchronizes canonical phone_number_routing from Meta channel writes, serializes by phone id, and refuses cross-workspace reassignment.';

commit;
