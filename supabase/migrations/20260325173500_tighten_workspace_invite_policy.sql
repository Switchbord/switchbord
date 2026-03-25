begin;

drop policy if exists "workspace invite management" on public.workspace_invites;

create policy "workspace invite management"
on public.workspace_invites
for all
to authenticated
using (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]))
with check (app.has_workspace_role(workspace_id, array['owner'::public.member_role, 'admin'::public.member_role]));

commit;
