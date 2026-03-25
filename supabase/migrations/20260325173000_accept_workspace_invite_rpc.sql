begin;

create or replace function public.accept_workspace_invite(
  target_invite_id uuid,
  target_user_id uuid
)
returns public.member_role
language plpgsql
security definer
set search_path = public
as $$
declare
  invite_record public.workspace_invites;
begin
  select *
  into invite_record
  from public.workspace_invites
  where id = target_invite_id
    and status = 'pending'
  for update;

  if not found then
    return null;
  end if;

  if invite_record.expires_at is not null and invite_record.expires_at < timezone('utc', now()) then
    update public.workspace_invites
    set status = 'expired',
        updated_at = timezone('utc', now())
    where id = target_invite_id;

    return null;
  end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (invite_record.workspace_id, target_user_id, invite_record.role)
  on conflict (workspace_id, user_id)
  do update set role = excluded.role;

  update public.workspace_invites
  set status = 'accepted',
      accepted_by_user_id = target_user_id,
      accepted_at = timezone('utc', now()),
      updated_at = timezone('utc', now())
  where id = target_invite_id
    and status = 'pending';

  return invite_record.role;
end;
$$;

revoke all on function public.accept_workspace_invite(uuid, uuid) from public;
revoke all on function public.accept_workspace_invite(uuid, uuid) from anon;
revoke all on function public.accept_workspace_invite(uuid, uuid) from authenticated;
grant execute on function public.accept_workspace_invite(uuid, uuid) to service_role;

commit;
