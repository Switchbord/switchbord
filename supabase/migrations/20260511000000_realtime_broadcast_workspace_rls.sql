begin;

-- Supabase Realtime Broadcast authorization for private workspace channels.
-- Channel topics used by @repo/realtime:
--   workspace:<workspace_id>:messages
--   workspace:<workspace_id>:conversations
--   workspace:<workspace_id>:typing
-- Keep this policy intentionally narrow: authenticated users may receive only
-- channels for workspaces where they are members.

drop policy if exists "workspace members can receive workspace broadcast channels" on realtime.messages;

create policy "workspace members can receive workspace broadcast channels"
on realtime.messages
for select
to authenticated
using (
  case
    when split_part(realtime.topic(), ':', 1) = 'workspace'
      and split_part(realtime.topic(), ':', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and split_part(realtime.topic(), ':', 3) in ('messages', 'conversations', 'typing')
    then app.has_workspace_access(split_part(realtime.topic(), ':', 2)::uuid)
    else false
  end
);

commit;
