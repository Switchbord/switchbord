begin;

create extension if not exists pgcrypto;

create table if not exists public.template_version_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  template_id uuid not null references public.templates(id) on delete cascade,
  template_version_id uuid references public.template_versions(id) on delete set null,
  webhook_event_id uuid references public.webhook_events(id) on delete set null,
  event_key text not null,
  event_type text not null,
  source text not null check (source in ('meta_webhook', 'meta_sync', 'switchbord')),
  meta_template_id text,
  field text,
  previous_values jsonb not null default '{}'::jsonb,
  new_values jsonb not null default '{}'::jsonb,
  payload jsonb not null default '{}'::jsonb,
  drift_detected boolean not null default false,
  summary text,
  created_at timestamptz not null default timezone('utc', now()),
  unique (workspace_id, event_key),
  constraint template_version_events_template_workspace_fk
    foreign key (template_id, workspace_id)
    references public.templates(id, workspace_id)
    on delete cascade
    deferrable initially deferred
);

create index if not exists idx_template_version_events_workspace_template_created
  on public.template_version_events(workspace_id, template_id, created_at desc);

create index if not exists idx_template_version_events_workspace_version_created
  on public.template_version_events(workspace_id, template_version_id, created_at desc)
  where template_version_id is not null;

create index if not exists idx_template_version_events_workspace_event_type_created
  on public.template_version_events(workspace_id, event_type, created_at desc);

create index if not exists idx_template_version_events_workspace_webhook_event
  on public.template_version_events(workspace_id, webhook_event_id)
  where webhook_event_id is not null;

create or replace function app.validate_template_version_event_scope()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
begin
  if new.template_version_id is not null and not exists (
    select 1
    from public.template_versions tv
    where tv.id = new.template_version_id
      and tv.workspace_id = new.workspace_id
      and tv.template_id = new.template_id
  ) then
    raise exception 'template_version_id must reference a version for the same template and workspace';
  end if;

  if new.webhook_event_id is not null and not exists (
    select 1
    from public.webhook_events we
    where we.id = new.webhook_event_id
      and we.workspace_id = new.workspace_id
  ) then
    raise exception 'webhook_event_id must reference an event for the same workspace';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_template_version_events_scope on public.template_version_events;
create trigger trg_template_version_events_scope
  before insert or update of workspace_id, template_id, template_version_id, webhook_event_id
  on public.template_version_events
  for each row execute function app.validate_template_version_event_scope();

create or replace function public.apply_template_update_event(
  p_workspace_id uuid,
  p_template_id uuid,
  p_template_patch jsonb,
  p_template_version_id uuid,
  p_webhook_event_id uuid,
  p_event_key text,
  p_event_type text,
  p_source text,
  p_meta_template_id text default null,
  p_field text default null,
  p_previous_values jsonb default '{}'::jsonb,
  p_new_values jsonb default '{}'::jsonb,
  p_payload jsonb default '{}'::jsonb,
  p_drift_detected boolean default false,
  p_summary text default null
)
returns table (
  template_id uuid,
  current_version_id uuid,
  event_inserted boolean
)
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_existing public.templates;
  v_updated public.templates;
  v_event_rows integer := 0;
begin
  select * into v_existing
  from public.templates t
  where t.workspace_id = p_workspace_id
    and t.id = p_template_id
  for update;

  if not found then
    raise exception 'template not found for workspace';
  end if;

  update public.templates t
  set
    status = coalesce((p_template_patch->>'status')::public.template_status, t.status),
    category = coalesce((p_template_patch->>'category')::public.template_category, t.category),
    preview = coalesce(p_template_patch->>'preview', t.preview),
    variables = case
      when p_template_patch ? 'variables' then array(select jsonb_array_elements_text(p_template_patch->'variables'))
      else t.variables
    end,
    components = case
      when p_template_patch ? 'components' then p_template_patch->'components'
      else t.components
    end,
    meta_template_id = case
      when p_template_patch ? 'meta_template_id' then nullif(p_template_patch->>'meta_template_id', '')
      else t.meta_template_id
    end,
    rejection_reason = case
      when p_template_patch ? 'rejection_reason' then nullif(p_template_patch->>'rejection_reason', '')
      else t.rejection_reason
    end,
    rejection_reasons = case
      when p_template_patch ? 'rejection_reasons' then p_template_patch->'rejection_reasons'
      else t.rejection_reasons
    end,
    quality_score = case
      when p_template_patch ? 'quality_score' then p_template_patch->'quality_score'
      else t.quality_score
    end,
    current_version_id = case
      when p_template_patch ? 'current_version_id' then (p_template_patch->>'current_version_id')::uuid
      else t.current_version_id
    end,
    last_synced_at = case
      when p_template_patch ? 'last_synced_at' then (p_template_patch->>'last_synced_at')::timestamptz
      else t.last_synced_at
    end,
    updated_at = case
      when p_template_patch ? 'updated_at' then (p_template_patch->>'updated_at')::timestamptz
      else timezone('utc', now())
    end
  where t.workspace_id = p_workspace_id
    and t.id = p_template_id
  returning * into v_updated;

  insert into public.template_version_events (
    workspace_id,
    template_id,
    template_version_id,
    webhook_event_id,
    event_key,
    event_type,
    source,
    meta_template_id,
    field,
    previous_values,
    new_values,
    payload,
    drift_detected,
    summary
  ) values (
    p_workspace_id,
    p_template_id,
    coalesce(p_template_version_id, v_updated.current_version_id),
    p_webhook_event_id,
    p_event_key,
    p_event_type,
    p_source,
    p_meta_template_id,
    p_field,
    coalesce(p_previous_values, '{}'::jsonb),
    coalesce(p_new_values, '{}'::jsonb),
    coalesce(p_payload, '{}'::jsonb),
    coalesce(p_drift_detected, false),
    p_summary
  )
  on conflict (workspace_id, event_key) do nothing;

  get diagnostics v_event_rows = row_count;

  return query select v_updated.id, v_updated.current_version_id, v_event_rows > 0;
end;
$$;

alter table public.template_version_events enable row level security;

drop policy if exists "template_version_events workspace read" on public.template_version_events;
create policy "template_version_events workspace read"
on public.template_version_events
for select
to authenticated
using (app.has_workspace_access(workspace_id));

grant select on public.template_version_events to authenticated;
grant all on public.template_version_events to service_role;

grant usage on schema public to service_role;

revoke all on function public.apply_template_update_event(
  uuid,
  uuid,
  jsonb,
  uuid,
  uuid,
  text,
  text,
  text,
  text,
  text,
  jsonb,
  jsonb,
  jsonb,
  boolean,
  text
) from public;
revoke execute on function public.apply_template_update_event(
  uuid,
  uuid,
  jsonb,
  uuid,
  uuid,
  text,
  text,
  text,
  text,
  text,
  jsonb,
  jsonb,
  jsonb,
  boolean,
  text
) from anon, authenticated;
grant execute on function public.apply_template_update_event(
  uuid,
  uuid,
  jsonb,
  uuid,
  uuid,
  text,
  text,
  text,
  text,
  text,
  jsonb,
  jsonb,
  jsonb,
  boolean,
  text
) to service_role;

commit;
