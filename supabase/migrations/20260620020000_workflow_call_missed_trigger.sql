begin;

alter table public.workflow_definitions
  drop constraint if exists workflow_definitions_trigger_type_check;

alter table public.workflow_definitions
  add constraint workflow_definitions_trigger_type_check
    check (trigger_type in ('webhook', 'call_missed', 'button', 'message_event', 'schedule', 'manual'));

alter table public.workflow_runs
  drop constraint if exists workflow_runs_trigger_type_check;

alter table public.workflow_runs
  add constraint workflow_runs_trigger_type_check
    check (trigger_type in ('webhook', 'call_missed', 'button', 'message_event', 'schedule', 'manual'));

commit;
