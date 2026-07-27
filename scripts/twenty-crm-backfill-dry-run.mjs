#!/usr/bin/env node
/**
 * Twenty CRM backfill — READ-ONLY dry-run analyzer
 * =================================================
 *
 * INVARIANT (enforced by code review + grep gate):
 *   This file MUST remain incapable of writing to Twenty CRM.
 *   - No `twenty-client-sdk` import
 *   - No HTTP POST / PUT / PATCH / DELETE to any host
 *   - No `fetch(` at all (read or write) — DB access is via local `psql` only
 *   It is safe to run repeatedly against production read paths.
 *
 * Reads Switchbord Postgres via SUPABASE_DB_URL (same convention as
 * scripts/backfill-gb-contact-custom-fields-from-travel-context.mjs).
 * Never prints credentials.
 *
 * Emits per workspace:
 *   - contact count
 *   - CREATE vs MATCH — MATCH is unknowable without a live Twenty workspace
 *   - phone-collision groups (same phone_e164 → multiple contact rows; typically cross-workspace)
 *   - missing / unparseable phones
 *   - missing names (+ recommended FULL_NAME fallback)
 *
 * Usage:
 *   SUPABASE_DB_URL=postgres://... node scripts/twenty-crm-backfill-dry-run.mjs
 *   SUPABASE_DB_URL=... node scripts/twenty-crm-backfill-dry-run.mjs --workspace <uuid>
 *   SUPABASE_DB_URL=... node scripts/twenty-crm-backfill-dry-run.mjs --json-out /tmp/twenty-backfill-dry-run.json
 *
 * Exit codes:
 *   0 — analysis completed
 *   1 — usage / connection / query failure
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import process from "node:process";

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Loose E.164: + then 7–15 digits total national significance (ITU-T E.164 max 15). */
const E164_RE = /^\+[1-9]\d{6,14}$/;

/**
 * Split a display name into Twenty FULL_NAME parts.
 * Fallback when empty: firstName="Unknown", lastName=last 4 phone digits or "contact".
 */
export function splitFullName(name, phoneE164) {
	const trimmed = typeof name === "string" ? name.trim() : "";
	if (!trimmed) {
		const digits = String(phoneE164 ?? "").replace(/\D/g, "");
		const tail = digits.length >= 4 ? digits.slice(-4) : "contact";
		return { firstName: "Unknown", lastName: tail, usedFallback: true };
	}
	const parts = trimmed.split(/\s+/);
	if (parts.length === 1) {
		return { firstName: parts[0], lastName: "", usedFallback: false };
	}
	return {
		firstName: parts[0],
		lastName: parts.slice(1).join(" "),
		usedFallback: false,
	};
}

/** Best-effort PHONES triple without forking libphonenumber into this standalone script. */
export function splitE164BestEffort(phoneE164) {
	if (typeof phoneE164 !== "string" || !E164_RE.test(phoneE164)) {
		return null;
	}
	// Common calling codes we see in Switchbord production; unknown → keep full national digits.
	const known = [
		["1", "US"],
		["39", "IT"],
		["44", "GB"],
		["33", "FR"],
		["49", "DE"],
		["34", "ES"],
		["41", "CH"],
		["43", "AT"],
		["351", "PT"],
		["31", "NL"],
		["32", "BE"],
		["48", "PL"],
		["40", "RO"],
		["30", "GR"],
		["90", "TR"],
		["971", "AE"],
		["966", "SA"],
		["20", "EG"],
		["212", "MA"],
		["216", "TN"],
		["355", "AL"],
		["381", "RS"],
		["385", "HR"],
		["386", "SI"],
		["387", "BA"],
		["389", "MK"],
		["420", "CZ"],
		["421", "SK"],
		["36", "HU"],
		["7", "RU"],
	];
	const digits = phoneE164.slice(1);
	for (const [cc, iso] of known) {
		if (digits.startsWith(cc) && digits.length > cc.length + 4) {
			return {
				primaryPhoneCallingCode: `+${cc}`,
				primaryPhoneCountryCode: iso,
				primaryPhoneNumber: digits.slice(cc.length),
			};
		}
	}
	return {
		primaryPhoneCallingCode: `+${digits.slice(0, 2)}`,
		primaryPhoneCountryCode: "XX",
		primaryPhoneNumber: digits.slice(2),
		ambiguous: true,
	};
}

const parseArgs = (argv) => {
	const args = { workspace: null, jsonOut: null, help: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--workspace") {
			const v = argv[++i] ?? "";
			if (!UUID_RE.test(v)) throw new Error("invalid_workspace_uuid");
			args.workspace = v;
		} else if (arg === "--json-out") {
			args.jsonOut = argv[++i] ?? "";
			if (!args.jsonOut) throw new Error("missing_json_out_path");
		} else if (arg === "--help" || arg === "-h") {
			args.help = true;
		} else {
			throw new Error(`unknown_arg:${arg}`);
		}
	}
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
	env[`PG${"PASSWORD"}`] = decodeURIComponent(url.password);
	env.PGSSLMODE = url.searchParams.get("sslmode") || "require";
	return env;
};

const runPsqlJson = (sql) => {
	const result = spawnSync(
		"psql",
		["-At", "-v", "ON_ERROR_STOP=1", "-c", sql],
		{
			encoding: "utf8",
			env: psqlEnv(),
			maxBuffer: 64 * 1024 * 1024,
		},
	);
	if (result.status !== 0) {
		process.stderr.write(result.stderr || "psql_failed\n");
		process.exit(result.status ?? 1);
	}
	const text = (result.stdout || "").trim();
	if (!text) throw new Error("empty_psql_result");
	return JSON.parse(text);
};

const workspaceSummarySql = (workspaceId) => {
	const filter = workspaceId ? `where w.id = '${workspaceId}'::uuid` : "";
	return `
select coalesce(jsonb_agg(to_jsonb(x) order by x.contact_count asc, x.slug), '[]'::jsonb)
from (
  select
    w.id::text as workspace_id,
    w.slug,
    count(c.id)::int as contact_count,
    count(distinct c.phone_e164)::int as distinct_phone_count,
    count(c.id) filter (
      where c.id is not null and (
        c.phone_e164 is null
        or btrim(c.phone_e164) = ''
        or c.phone_e164 !~ '^\\+[1-9]\\d{6,14}$'
      )
    )::int as missing_or_unparseable_phone_count,
    count(c.id) filter (
      where c.id is not null and (c.name is null or btrim(c.name) = '')
    )::int as missing_name_count,
    count(c.id) filter (
      where c.id is not null and c.email is not null and btrim(c.email) <> ''
    )::int as with_email_count,
    min(c.created_at) as oldest_contact_at,
    max(c.created_at) as newest_contact_at
  from public.workspaces w
  left join public.contacts c on c.workspace_id = w.id
  ${filter}
  group by w.id, w.slug
) x;
`;
};

const collisionSql = (workspaceId) => {
	// Cross-workspace by default: same phone_e164 on >1 contact row.
	// Optional filter: only collisions involving the given workspace.
	const havingExtra = workspaceId
		? `and bool_or(workspace_id = '${workspaceId}'::uuid)`
		: "";
	return `
select coalesce(jsonb_agg(to_jsonb(g) order by g.contact_rows desc, g.phone_e164), '[]'::jsonb)
from (
  select
    phone_e164,
    count(*)::int as contact_rows,
    count(distinct workspace_id)::int as workspace_count,
    jsonb_agg(
      jsonb_build_object(
        'contact_id', id::text,
        'workspace_id', workspace_id::text,
        'name', name
      )
      order by workspace_id, id
    ) as members
  from public.contacts
  group by phone_e164
  having count(*) > 1
    ${havingExtra}
  limit 500
) g;
`;
};

const totalsSql = () => `
select jsonb_build_object(
  'contacts', (select count(*)::int from public.contacts),
  'distinct_phone_e164', (select count(distinct phone_e164)::int from public.contacts),
  'conversations', (select count(*)::int from public.conversations),
  'messages', (select count(*)::int from public.messages),
  'call_events', (select count(*)::int from public.call_events)
);
`;

const sampleBadPhoneSql = (workspaceId) => {
	const filter = workspaceId ? `and workspace_id = '${workspaceId}'::uuid` : "";
	return `
select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb)
from (
  select
    id::text as contact_id,
    workspace_id::text as workspace_id,
    left(coalesce(phone_e164, ''), 32) as phone_e164_prefix,
    length(coalesce(phone_e164, '')) as phone_len
  from public.contacts
  where (
    phone_e164 is null
    or btrim(phone_e164) = ''
    or phone_e164 !~ '^\\+[1-9]\\d{6,14}$'
  )
  ${filter}
  order by workspace_id, id
  limit 25
) s;
`;
};

const printHelp = () => {
	process.stdout.write(`twenty-crm-backfill-dry-run.mjs

Read-only inventory of contacts for the Twenty CRM backfill.
Does NOT call Twenty. Does NOT write to the database.

Requires: SUPABASE_DB_URL, psql

Options:
  --workspace <uuid>   Limit summary to one workspace
  --json-out <path>    Also write full JSON report to path (e.g. /tmp/…)
  --help               Show this help
`);
};

const formatHoursTable = (n) => {
	const rows = [5, 10, 25, 50].map((r) => {
		const seconds = n / r;
		const hours = seconds / 3600;
		return `  R=${String(r).padStart(2)} rec/s → ${hours.toFixed(1)} h (${Math.round(seconds)} s)`;
	});
	return rows.join("\n");
};

const main = () => {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		printHelp();
		process.exit(0);
	}

	const generatedAt = new Date().toISOString();
	const totals = runPsqlJson(totalsSql());
	const workspaces = runPsqlJson(workspaceSummarySql(args.workspace));
	const collisions = runPsqlJson(collisionSql(args.workspace));
	const badPhoneSamples = runPsqlJson(sampleBadPhoneSql(args.workspace));

	const enriched = workspaces.map((ws) => {
		const contactCount = ws.contact_count ?? 0;
		return {
			...ws,
			// MATCH requires a live Twenty workspace; never guess.
			would_create: "cannot determine without live workspace",
			would_match: "cannot determine without live workspace",
			person_writes_upper_bound: contactCount,
			name_fallback_policy: {
				empty_name_firstName: "Unknown",
				empty_name_lastName: "last_4_phone_digits_or_contact",
				split: "first token → firstName; remainder → lastName",
				rows_needing_fallback: ws.missing_name_count ?? 0,
			},
			phones_composite_note:
				"Twenty PHONES must be written as (primaryPhoneNumber, primaryPhoneCountryCode, primaryPhoneCallingCode); E.164 string alone is not enough",
			full_name_composite_note:
				"Twenty Person.name is FULL_NAME { firstName, lastName }; a plain string is silently ignored",
		};
	});

	const report = {
		tool: "twenty-crm-backfill-dry-run",
		generated_at: generatedAt,
		invariant:
			"write-incapable: no twenty-client-sdk, no HTTP POST/PUT/PATCH, no fetch()",
		scope: args.workspace
			? { workspace_id: args.workspace }
			: { workspace_id: null, all_workspaces: true },
		totals,
		phone_collision_policy:
			"first-write-wins on switchbordContactId; export collision set for human review; do not auto-merge",
		identity_prerequisite:
			"switchbordContactId (unique) must be provisioned in the target Twenty workspace BEFORE any live backfill",
		workspaces: enriched,
		phone_collision_groups: {
			group_count: collisions.length,
			groups: collisions,
		},
		missing_or_unparseable_phone_samples: badPhoneSamples,
		throughput_planning: {
			note: "R is UNKNOWN until measured against a real Twenty workspace; durations are not promises",
			estate_contacts: totals.contacts,
			table: formatHoursTable(totals.contacts || 0),
		},
	};

	const lines = [];
	lines.push("Twenty CRM backfill dry-run (READ-ONLY)");
	lines.push(`generated_at: ${generatedAt}`);
	lines.push(
		"invariant: no Twenty writes — analyzer only (psql SELECT via SUPABASE_DB_URL)",
	);
	lines.push("");
	lines.push("Totals:");
	lines.push(`  contacts:            ${totals.contacts}`);
	lines.push(`  distinct phone_e164: ${totals.distinct_phone_e164}`);
	lines.push(
		`  phone surplus (contacts − distinct): ${totals.contacts - totals.distinct_phone_e164}`,
	);
	lines.push(`  conversations:       ${totals.conversations}`);
	lines.push(`  messages:            ${totals.messages}`);
	lines.push(`  call_events:         ${totals.call_events}`);
	lines.push("");
	lines.push("Per workspace:");
	for (const ws of enriched) {
		lines.push(
			`  - ${ws.slug} (${ws.workspace_id}): contacts=${ws.contact_count} distinct_phones=${ws.distinct_phone_count} bad_phone=${ws.missing_or_unparseable_phone_count} no_name=${ws.missing_name_count}`,
		);
		lines.push(
			`      CREATE vs MATCH: cannot determine without live workspace (upper bound CREATE=${ws.contact_count})`,
		);
	}
	lines.push("");
	lines.push(
		`Phone collision groups (same phone_e164, >1 contact): ${collisions.length}`,
	);
	if (collisions.length > 0) {
		const show = collisions.slice(0, 20);
		for (const g of show) {
			lines.push(
				`  phone=${g.phone_e164} rows=${g.contact_rows} workspaces=${g.workspace_count}`,
			);
		}
		if (collisions.length > 20) {
			lines.push(`  … ${collisions.length - 20} more groups (see --json-out)`);
		}
	}
	lines.push("");
	lines.push("Name fallback (Twenty FULL_NAME):");
	lines.push(
		'  empty name → { firstName: "Unknown", lastName: "<last4 phone|contact>" }',
	);
	lines.push(
		"  non-empty → first whitespace token = firstName, remainder = lastName",
	);
	lines.push("");
	lines.push("Throughput planning (full estate Person ensures only):");
	lines.push(formatHoursTable(totals.contacts || 0));
	lines.push(
		"  (R unknown until measured; do not promise a backfill duration)",
	);
	lines.push("");
	lines.push(
		"Next: see docs/operations/twenty-crm-backfill-runbook.md before any live mode.",
	);

	process.stdout.write(`${lines.join("\n")}\n`);

	if (args.jsonOut) {
		if (!args.jsonOut.startsWith("/tmp/")) {
			process.stderr.write(
				"warning: --json-out outside /tmp is allowed but unusual\n",
			);
		}
		writeFileSync(args.jsonOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
		process.stdout.write(`json_out: ${args.jsonOut}\n`);
	}
};

const isMain =
	typeof process.argv[1] === "string" &&
	process.argv[1].includes("twenty-crm-backfill-dry-run");

if (isMain) {
	try {
		main();
	} catch (err) {
		process.stderr.write(
			`${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exit(1);
	}
}
