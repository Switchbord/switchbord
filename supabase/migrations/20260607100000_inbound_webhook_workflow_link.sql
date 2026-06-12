begin;

alter table public.inbound_webhook_configs
  add column if not exists workflow_id uuid;

alter table public.inbound_webhook_configs
  drop constraint if exists inbound_webhook_configs_workflow_workspace_fk;

alter table public.inbound_webhook_configs
  add constraint inbound_webhook_configs_workflow_workspace_fk
    foreign key (workflow_id, workspace_id)
    references public.workflow_definitions(id, workspace_id)
    on delete set null (workflow_id);

create index if not exists idx_inbound_webhook_configs_workspace_workflow
  on public.inbound_webhook_configs (workspace_id, workflow_id)
  where workflow_id is not null;

commit;
