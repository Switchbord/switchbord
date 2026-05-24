begin;

create extension if not exists pgcrypto;

do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conname = 'templates_workspace_id_name_locale_key'
      and conrelid = 'public.templates'::regclass
  ) then
    alter table public.templates
      drop constraint templates_workspace_id_name_locale_key;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'templates_workspace_channel_name_locale_key'
      and conrelid = 'public.templates'::regclass
  ) then
    alter table public.templates
      add constraint templates_workspace_channel_name_locale_key
      unique (workspace_id, channel_id, name, locale);
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'templates_id_workspace_id_key'
      and conrelid = 'public.templates'::regclass
  ) then
    alter table public.templates
      add constraint templates_id_workspace_id_key unique (id, workspace_id);
  end if;
end $$;

create or replace function app.template_version_canonical_jsonb(p_value jsonb)
returns text
language plpgsql
immutable
as $$
declare
  v_type text;
  v_result text;
begin
  v_type := jsonb_typeof(p_value);

  if v_type is null or v_type = 'null' then
    return 'null';
  end if;

  if v_type = 'object' then
    select '{' || coalesce(string_agg(to_json(key)::text || ':' || app.template_version_canonical_jsonb(value), ',' order by key), '') || '}'
      into v_result
    from jsonb_each(p_value);
    return v_result;
  end if;

  if v_type = 'array' then
    select '[' || coalesce(string_agg(app.template_version_canonical_jsonb(value), ',' order by ordinality), '') || ']'
      into v_result
    from jsonb_array_elements(p_value) with ordinality;
    return v_result;
  end if;

  return p_value::text;
end;
$$;

create or replace function app.template_version_content_hash(
  p_meta_template_id text,
  p_name text,
  p_locale text,
  p_category public.template_category,
  p_status public.template_status,
  p_components jsonb,
  p_variables text[],
  p_preview text
)
returns text
language sql
immutable
as $$
  select md5(concat_ws(
    '|',
    coalesce(p_meta_template_id, ''),
    p_name,
    p_locale,
    p_category::text,
    p_status::text,
    app.template_version_canonical_jsonb(coalesce(p_components, '[]'::jsonb)),
    array_to_string(coalesce(p_variables, '{}'::text[]), ','),
    coalesce(p_preview, '')
  ));
$$;

create table if not exists public.template_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  template_id uuid not null,
  channel_id uuid references public.channels(id) on delete set null,
  version_number integer not null check (version_number > 0),
  content_hash text not null check (content_hash ~ '^[a-f0-9]{32}$'),
  source text not null default 'switchbord' check (source in ('switchbord', 'meta', 'git', 'import', 'backfill')),
  components jsonb not null default '[]'::jsonb,
  variables text[] not null default '{}',
  preview text not null default '',
  category public.template_category not null,
  locale text not null,
  status public.template_status not null default 'draft',
  meta_template_id text,
  source_metadata jsonb not null default '{}'::jsonb,
  submitted_at timestamptz,
  approved_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (template_id, version_number),
  unique (workspace_id, template_id, content_hash),
  constraint template_versions_template_workspace_fk
    foreign key (template_id, workspace_id)
    references public.templates(id, workspace_id)
    on delete cascade
    deferrable initially deferred
);

create index if not exists idx_template_versions_workspace_template_version
  on public.template_versions(workspace_id, template_id, version_number desc);

create index if not exists idx_template_versions_workspace_content_hash
  on public.template_versions(workspace_id, content_hash);

create index if not exists idx_template_versions_workspace_meta_template_id
  on public.template_versions(workspace_id, meta_template_id)
  where meta_template_id is not null;

alter table public.template_versions enable row level security;

drop policy if exists "template_versions workspace access" on public.template_versions;
drop policy if exists "template_versions workspace read" on public.template_versions;
create policy "template_versions workspace read"
on public.template_versions
for select
to authenticated
using (app.has_workspace_access(workspace_id));

create or replace function app.prevent_template_version_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if exists (
      select 1
      from public.templates t
      where t.id = old.template_id
    ) then
      raise exception 'template_versions are immutable';
    end if;
    return old;
  end if;

  raise exception 'template_versions are immutable';
end;
$$;

drop trigger if exists trg_template_versions_prevent_update on public.template_versions;
create trigger trg_template_versions_prevent_update
  before update on public.template_versions
  for each row execute function app.prevent_template_version_mutation();

drop trigger if exists trg_template_versions_prevent_delete on public.template_versions;
create trigger trg_template_versions_prevent_delete
  before delete on public.template_versions
  for each row execute function app.prevent_template_version_mutation();

alter table public.templates
  add column if not exists current_version_id uuid references public.template_versions(id) on delete set null;

create or replace function app.validate_template_current_version_scope()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
begin
  if new.current_version_id is null then
    return new;
  end if;

  if not exists (
    select 1
    from public.template_versions tv
    where tv.id = new.current_version_id
      and tv.template_id = new.id
      and tv.workspace_id = new.workspace_id
  ) then
    raise exception 'current_version_id must reference a version for the same template and workspace';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_templates_current_version_scope on public.templates;
create trigger trg_templates_current_version_scope
  before insert or update of current_version_id on public.templates
  for each row execute function app.validate_template_current_version_scope();

create or replace function app.create_template_version_for_row(
  p_template public.templates,
  p_source text,
  p_source_metadata jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_hash text;
  v_version_number integer;
  v_version_id uuid;
begin
  v_hash := app.template_version_content_hash(
    p_template.meta_template_id,
    p_template.name,
    p_template.locale,
    p_template.category,
    p_template.status,
    p_template.components,
    p_template.variables,
    p_template.preview
  );

  select tv.id into v_version_id
  from public.template_versions tv
  where tv.workspace_id = p_template.workspace_id
    and tv.template_id = p_template.id
    and tv.content_hash = v_hash
  limit 1;

  if v_version_id is not null then
    return v_version_id;
  end if;

  select coalesce(max(tv.version_number), 0) + 1 into v_version_number
  from public.template_versions tv
  where tv.template_id = p_template.id;

  insert into public.template_versions (
    workspace_id,
    template_id,
    channel_id,
    version_number,
    content_hash,
    source,
    components,
    variables,
    preview,
    category,
    locale,
    status,
    meta_template_id,
    source_metadata,
    submitted_at,
    approved_at,
    created_at,
    updated_at
  ) values (
    p_template.workspace_id,
    p_template.id,
    p_template.channel_id,
    v_version_number,
    v_hash,
    p_source,
    p_template.components,
    p_template.variables,
    p_template.preview,
    p_template.category,
    p_template.locale,
    p_template.status,
    p_template.meta_template_id,
    coalesce(p_source_metadata, '{}'::jsonb),
    case when p_template.status = 'pending_approval' then p_template.updated_at else null end,
    case when p_template.status = 'approved' then p_template.updated_at else null end,
    p_template.created_at,
    p_template.updated_at
  )
  on conflict (workspace_id, template_id, content_hash) do nothing
  returning id into v_version_id;

  if v_version_id is null then
    select tv.id into v_version_id
    from public.template_versions tv
    where tv.workspace_id = p_template.workspace_id
      and tv.template_id = p_template.id
      and tv.content_hash = v_hash
    limit 1;
  end if;

  return v_version_id;
end;
$$;

create or replace function app.templates_version_content_insert()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_version_id uuid;
begin
  v_version_id := app.create_template_version_for_row(
    new,
    'switchbord',
    jsonb_build_object('template_name', new.name, 'created_by_trigger', true)
  );

  new.current_version_id := v_version_id;
  return new;
end;
$$;

drop trigger if exists trg_templates_version_content_insert on public.templates;
create trigger trg_templates_version_content_insert
  before insert on public.templates
  for each row execute function app.templates_version_content_insert();

create or replace function app.templates_version_content_update()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_version_id uuid;
begin
  if tg_op = 'UPDATE' and (
    old.name is distinct from new.name or
    old.locale is distinct from new.locale or
    old.category is distinct from new.category or
    old.status is distinct from new.status or
    old.variables is distinct from new.variables or
    old.preview is distinct from new.preview or
    old.meta_template_id is distinct from new.meta_template_id or
    old.components is distinct from new.components or
    old.channel_id is distinct from new.channel_id
  ) then
    v_version_id := app.create_template_version_for_row(
      new,
      'meta',
      jsonb_build_object('template_name', new.name, 'updated_by_trigger', true)
    );
    new.current_version_id := v_version_id;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_templates_version_content_update on public.templates;
create trigger trg_templates_version_content_update
  before update of name, locale, category, status, variables, preview, meta_template_id, components, channel_id on public.templates
  for each row execute function app.templates_version_content_update();

with version_source as (
  select
    t.id as template_id,
    t.workspace_id,
    t.channel_id,
    1 as version_number,
    app.template_version_content_hash(
      t.meta_template_id,
      t.name,
      t.locale,
      t.category,
      t.status,
      t.components,
      t.variables,
      t.preview
    ) as content_hash,
    'backfill'::text as source,
    t.components,
    t.variables,
    t.preview,
    t.category,
    t.locale,
    t.status,
    t.meta_template_id,
    jsonb_build_object('template_name', t.name) as source_metadata,
    case when t.status = 'pending_approval' then t.updated_at else null end as submitted_at,
    case when t.status = 'approved' then t.updated_at else null end as approved_at,
    t.created_at,
    t.updated_at
  from public.templates t
), _inserted_versions as (
  insert into public.template_versions (
    workspace_id,
    template_id,
    channel_id,
    version_number,
    content_hash,
    source,
    components,
    variables,
    preview,
    category,
    locale,
    status,
    meta_template_id,
    source_metadata,
    submitted_at,
    approved_at,
    created_at,
    updated_at
  )
  select
    workspace_id,
    template_id,
    channel_id,
    version_number,
    content_hash,
    source,
    components,
    variables,
    preview,
    category,
    locale,
    status,
    meta_template_id,
    source_metadata,
    submitted_at,
    approved_at,
    created_at,
    updated_at
  from version_source
  on conflict (template_id, version_number) do nothing
  returning id, template_id
)
update public.templates t
set current_version_id = v.id
from public.template_versions v
where v.template_id = t.id
  and v.version_number = 1
  and t.current_version_id is null;

commit;
