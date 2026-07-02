#!/usr/bin/env node
/**
 * Backfill GB workspace contact custom_fields from bounded
 * contact_travel_context_snapshots rows.
 *
 * This converts already-sanitized gb_travel_context_v1 snapshots into generic
 * /contacts attributes so the /inbox bio/info pane can render a sketch-style
 * attributes list. The SQL deliberately derives only aggregate/display values:
 * counts, party composition, child ages, destinations, preferred months, and
 * optional LTV. It does not copy names, phone/email, document data, reservation
 * references, or raw UDB payloads.
 *
 * Usage:
 *   SUPABASE_DB_URL=postgres://... node scripts/backfill-gb-contact-custom-fields-from-travel-context.mjs --workspace <uuid> --dry-run
 *   SUPABASE_DB_URL=postgres://... node scripts/backfill-gb-contact-custom-fields-from-travel-context.mjs --workspace <uuid> --apply
 */
import { spawnSync } from "node:child_process";
import process from "node:process";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const parseArgs = (argv) => {
	const args = { workspace: "", apply: false, dryRun: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--workspace") args.workspace = argv[++i] ?? "";
		else if (arg === "--apply") args.apply = true;
		else if (arg === "--dry-run") args.dryRun = true;
		else throw new Error(`unknown_arg:${arg}`);
	}
	if (!UUID_RE.test(args.workspace))
		throw new Error("missing_or_invalid_workspace");
	if (args.apply === args.dryRun)
		throw new Error("choose_exactly_one_apply_or_dry_run");
	return args;
};

const psqlEnv = () => {
	const raw = process.env.SUPABASE_DB_URL;
	if (!raw) throw new Error("missing_SUPABASE_DB_URL");
	const url = new URL(raw.replace("sslmode=no-verify", "sslmode=require"));
	const env = { ...process.env };
	delete env.SUPABASE_DB_URL;
	env.PGHOST = url.hostname;
	env.PGPORT = url.port || "5432";
	env.PGDATABASE = decodeURIComponent(url.pathname.replace(/^\//, ""));
	env.PGUSER = decodeURIComponent(url.username);
	env["PG" + "PASSWORD"] = decodeURIComponent(url.password);
	env.PGSSLMODE = url.searchParams.get("sslmode") || "require";
	return env;
};

const baseCte = (workspace) => `
with src as (
  select s.workspace_id, s.contact_id, s.context
  from public.contact_travel_context_snapshots s
  join public.contacts c on c.id = s.contact_id and c.workspace_id = s.workspace_id
  where s.workspace_id = '${workspace}'::uuid
), mapped as (
  select
    workspace_id,
    contact_id,
    nullif(context #>> '{history,reservationsCount}', '') as reservations_count,
    nullif(context #>> '{history,quotedCount}', '') as quoted_count,
    nullif(context #>> '{history,confirmedCount}', '') as confirmed_count,
    nullif(context #>> '{party,typicalPaxCount}', '') as pax_count,
    nullif(context #>> '{party,adultsCount}', '') as adults_count,
    nullif(context #>> '{party,childrenCount}', '') as children_count,
    case when jsonb_typeof(context #> '{party,childrenAges}') = 'array' then (
      select string_agg(value, ', ' order by (value::int))
      from jsonb_array_elements_text(context #> '{party,childrenAges}') as e(value)
      where value ~ '^[0-9]{1,3}$'
    ) end as children_ages,
    case when jsonb_typeof(context #> '{preferences,confirmedDestinations}') = 'array' then (
      select string_agg(left(value, 120), ', ' order by ord)
      from jsonb_array_elements_text(context #> '{preferences,confirmedDestinations}') with ordinality as e(value, ord)
      where length(trim(value)) > 0
    ) end as confirmed_destinations,
    case when jsonb_typeof(context #> '{preferences,quotedDestinations}') = 'array' then (
      select string_agg(left(value, 120), ', ' order by ord)
      from jsonb_array_elements_text(context #> '{preferences,quotedDestinations}') with ordinality as e(value, ord)
      where length(trim(value)) > 0
    ) end as quoted_destinations,
    case when jsonb_typeof(context #> '{preferences,preferredMonths}') = 'array' then (
      select string_agg(value, ', ' order by (value::int))
      from jsonb_array_elements_text(context #> '{preferences,preferredMonths}') as e(value)
      where value ~ '^[0-9]{1,2}$' and value::int between 1 and 12
    ) end as preferred_months,
    nullif(context #>> '{commercial,ltvNet}', '') as ltv_net
  from src
), filtered as (
  select * from mapped
  where reservations_count is not null
     or quoted_count is not null
     or confirmed_count is not null
     or pax_count is not null
     or adults_count is not null
     or children_count is not null
     or children_ages is not null
     or confirmed_destinations is not null
     or quoted_destinations is not null
     or preferred_months is not null
     or ltv_net is not null
)
`;

const dryRunSql = (workspace) => `${baseCte(workspace)}
select jsonb_pretty(jsonb_build_object(
  'workspaceId', '${workspace}',
  'candidateContacts', count(*),
  'withQuotes', count(*) filter (where quoted_count is not null),
  'withConfirmed', count(*) filter (where confirmed_count is not null),
  'withChildrenAges', count(*) filter (where children_ages is not null),
  'withLtv', count(*) filter (where ltv_net is not null)
)) from filtered;
`;

const applySql = (workspace) => `
begin;

insert into public.contact_field_definitions (workspace_id, name, field_type, options, is_required, sort_order)
values
  ('${workspace}'::uuid, 'N. prenotazioni', 'number', '{}'::jsonb, false, 10),
  ('${workspace}'::uuid, 'N. preventivi', 'number', '{}'::jsonb, false, 20),
  ('${workspace}'::uuid, 'N. confermate', 'number', '{}'::jsonb, false, 30),
  ('${workspace}'::uuid, 'Pax tipico', 'number', '{}'::jsonb, false, 40),
  ('${workspace}'::uuid, 'Adulti', 'number', '{}'::jsonb, false, 50),
  ('${workspace}'::uuid, 'Bambini', 'number', '{}'::jsonb, false, 60),
  ('${workspace}'::uuid, 'Età bambini', 'text', '{}'::jsonb, false, 70),
  ('${workspace}'::uuid, 'Destinazioni confermate', 'text', '{}'::jsonb, false, 80),
  ('${workspace}'::uuid, 'Destinazioni preventivi', 'text', '{}'::jsonb, false, 90),
  ('${workspace}'::uuid, 'Mesi preferiti', 'text', '{}'::jsonb, false, 100),
  ('${workspace}'::uuid, 'LTV netto', 'number', '{}'::jsonb, false, 110)
on conflict (workspace_id, name) do update set
  field_type = excluded.field_type,
  sort_order = excluded.sort_order;

${baseCte(workspace)}
, updated as (
  update public.contacts c
  set custom_fields = coalesce(c.custom_fields, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'N. prenotazioni', case when f.reservations_count ~ '^[0-9]+$' then f.reservations_count::int end,
    'N. preventivi', case when f.quoted_count ~ '^[0-9]+$' then f.quoted_count::int end,
    'N. confermate', case when f.confirmed_count ~ '^[0-9]+$' then f.confirmed_count::int end,
    'Pax tipico', case when f.pax_count ~ '^[0-9]+$' then f.pax_count::int end,
    'Adulti', case when f.adults_count ~ '^[0-9]+$' then f.adults_count::int end,
    'Bambini', case when f.children_count ~ '^[0-9]+$' then f.children_count::int end,
    'Età bambini', f.children_ages,
    'Destinazioni confermate', f.confirmed_destinations,
    'Destinazioni preventivi', f.quoted_destinations,
    'Mesi preferiti', f.preferred_months,
    'LTV netto', case when f.ltv_net ~ '^[0-9]+(\\.[0-9]+)?$' then round(f.ltv_net::numeric, 2) end
  ))
  from filtered f
  where c.workspace_id = f.workspace_id
    and c.id = f.contact_id
  returning c.id
)
select 'updated_contacts|' || count(*) from updated;

commit;
`;

const runPsql = (sql) => {
	const result = spawnSync(
		"psql",
		["-At", "-v", "ON_ERROR_STOP=1", "-c", sql],
		{
			encoding: "utf8",
			env: psqlEnv(),
			maxBuffer: 10 * 1024 * 1024,
		},
	);
	if (result.status !== 0) {
		process.stderr.write(result.stderr);
		process.exit(result.status ?? 1);
	}
	process.stdout.write(result.stdout);
};

const args = parseArgs(process.argv.slice(2));
runPsql(args.apply ? applySql(args.workspace) : dryRunSql(args.workspace));
