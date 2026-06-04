-- BORD: Tighten conversation_attributions RLS to SELECT-only for workspace members.
--
-- Audit finding H-1 (2026-06-04): conversation_attributions was the only new
-- table from the 2026-05-20..06-03 window whose RLS policy was `FOR ALL`,
-- letting any authenticated workspace member INSERT/UPDATE/DELETE attribution
-- rows (meta_ad_id, utm_*, enrichment_status, headline, ...) directly through
-- PostgREST. Every comparable table created the same fortnight
-- (conversation_review_requests, gb_agent_workspace_settings,
-- gb_agent_user_access, template_versions, template_version_events) is
-- deliberately SELECT-only, with writes reserved for service_role.
--
-- All application access to conversation_attributions runs through the
-- service_role admin client (packages/database adapters: webhook.ts,
-- conversations.ts, ctwa-attribution-enrichment.ts) which bypasses RLS, so
-- narrowing the member-facing policy to read-only does not affect any
-- legitimate write path. This aligns the attribution audit table's security
-- posture with its siblings and removes a multi-tenant write/tamper surface.
--
-- anon was already fully blocked (app.has_workspace_access uses auth.uid()).

begin;

drop policy if exists conversation_attributions_workspace_access
  on public.conversation_attributions;

drop policy if exists conversation_attributions_workspace_read
  on public.conversation_attributions;

create policy conversation_attributions_workspace_read
  on public.conversation_attributions
  for select
  using (app.has_workspace_access(workspace_id));

-- No INSERT/UPDATE/DELETE policy: writes are performed exclusively by the
-- service_role admin client, which bypasses RLS. Authenticated members and
-- anon therefore have read-only visibility scoped to their workspace.

commit;
