begin;

-- BORD-275: consolidate legacy roles into canonical alpha roles.
-- Legacy values remain in enum for compatibility, but no longer used by app/UI.

update public.workspace_members
set role = 'admin'
where role in ('developer', 'analyst');

update public.workspace_members
set role = 'user'
where role in ('agent', 'viewer');

update public.workspace_invites
set role = 'admin'
where role in ('developer', 'analyst');

update public.workspace_invites
set role = 'user'
where role in ('agent', 'viewer');

commit;
