-- BORD-760: Attribute outbound template sends to immutable template_versions at send time.

alter table public.messages
  add column if not exists template_version_id uuid;

alter table public.campaign_recipients
  add column if not exists template_version_id uuid;

alter table public.messages
  drop constraint if exists messages_template_version_id_fkey,
  add constraint messages_template_version_id_fkey
    foreign key (template_version_id)
    references public.template_versions(id)
    on delete set null;

alter table public.campaign_recipients
  drop constraint if exists campaign_recipients_template_version_id_fkey,
  add constraint campaign_recipients_template_version_id_fkey
    foreign key (template_version_id)
    references public.template_versions(id)
    on delete set null;

create index if not exists idx_messages_workspace_template_version_id
  on public.messages(workspace_id, template_version_id)
  where template_version_id is not null;

create index if not exists idx_campaign_recipients_workspace_template_version_id
  on public.campaign_recipients(workspace_id, template_version_id)
  where template_version_id is not null;

comment on column public.messages.template_version_id is
  'Immutable template_versions.id pinned when an outbound template message is enqueued for dispatch.';

comment on column public.campaign_recipients.template_version_id is
  'Immutable template_versions.id pinned when a campaign recipient template send is materialized.';

create or replace function app.validate_message_template_version_scope()
returns trigger
language plpgsql
set search_path = public, app
as $$
begin
  if new.template_version_id is null then
    return new;
  end if;

  if not exists (
    select 1
    from public.template_versions tv
    where tv.id = new.template_version_id
      and tv.workspace_id = new.workspace_id
  ) then
    raise exception 'messages.template_version_id must reference a template_version in the same workspace';
  end if;

  if new.send_mode = 'template' and new.template_name is not null and not exists (
    select 1
    from public.template_versions tv
    join public.templates t
      on t.id = tv.template_id
     and t.workspace_id = tv.workspace_id
    where tv.id = new.template_version_id
      and tv.workspace_id = new.workspace_id
      and t.name = new.template_name
  ) then
    raise exception 'messages.template_version_id must match the template_name for template sends';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_messages_template_version_scope on public.messages;
create trigger trg_messages_template_version_scope
  before insert or update of workspace_id, send_mode, template_name, template_version_id on public.messages
  for each row execute function app.validate_message_template_version_scope();

create or replace function app.validate_campaign_recipient_template_version_scope()
returns trigger
language plpgsql
set search_path = public, app
as $$
declare
  v_campaign_template_id uuid;
begin
  if new.template_version_id is null then
    return new;
  end if;

  select c.template_id into v_campaign_template_id
  from public.campaigns c
  where c.id = new.campaign_id
    and c.workspace_id = new.workspace_id;

  if not exists (
    select 1
    from public.template_versions tv
    where tv.id = new.template_version_id
      and tv.workspace_id = new.workspace_id
      and (
        v_campaign_template_id is null
        or tv.template_id = v_campaign_template_id
      )
  ) then
    raise exception 'campaign_recipients.template_version_id must reference a compatible template_version in the same workspace';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_campaign_recipients_template_version_scope on public.campaign_recipients;
create trigger trg_campaign_recipients_template_version_scope
  before insert or update of workspace_id, campaign_id, template_version_id on public.campaign_recipients
  for each row execute function app.validate_campaign_recipient_template_version_scope();
