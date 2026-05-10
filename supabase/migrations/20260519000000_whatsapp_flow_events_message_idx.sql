begin;

create index if not exists whatsapp_flow_events_workspace_event_message_idx
  on public.whatsapp_flow_events(workspace_id, event_type, message_id, created_at desc)
  where message_id is not null;

commit;
