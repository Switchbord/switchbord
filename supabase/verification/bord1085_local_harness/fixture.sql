-- BORD-1085 local harness fixture, applied after the migration chain replay and before the
-- BORD-1085 migration. LOCAL ONLY. All values are synthetic.
--
-- Two workspaces, one member of workspace A, Vault secrets for workspace B, and one
-- audit_logs row in workspace B.

insert into auth.users (id, email) values
  ('000000aa-0000-4000-8000-0000000000aa', 'member-a@example.invalid');

insert into public.workspaces (id, slug, name) values
  ('0000000a-0000-4000-8000-00000000000a', 'harness-a', 'Harness A'),
  ('0000000b-0000-4000-8000-00000000000b', 'harness-b', 'Harness B');

insert into public.workspace_members (workspace_id, user_id, role) values
  ('0000000a-0000-4000-8000-00000000000a', '000000aa-0000-4000-8000-0000000000aa', 'admin');

insert into app_private.workspace_secret_bindings (workspace_id, secret_kind, vault_secret_id, masked_hint)
select '0000000b-0000-4000-8000-00000000000b', s.kind, vault.create_secret(s.value, 'harness-b-' || s.kind), '****'
  from (values ('meta-access-token', 'synthetic-secret-b'),
               ('meta-verify-token', 'synthetic-verify-token-b')) as s (kind, value);

insert into public.audit_logs (workspace_id, action, entity_type, resource_type)
values ('0000000b-0000-4000-8000-00000000000b', 'harness.seed', 'harness', 'harness');

-- One pending and one stale running outbox job in workspace B, for the claim/release RPC probes.
insert into public.outbox_jobs (workspace_id, job_type, status, payload)
values ('0000000b-0000-4000-8000-00000000000b', 'message.dispatch', 'pending', '{"synthetic": true}');
insert into public.outbox_jobs (workspace_id, job_type, status, started_at, payload)
values ('0000000b-0000-4000-8000-00000000000b', 'message.dispatch', 'running', now() - interval '1 hour',
        '{"synthetic": true}');
