import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// BORD-1085 (PLT-01, DB-06): static guards for the secret-RPC / ops-table grant migration.
// Real-Postgres RED/GREEN probes live in supabase/verification/bord1085_local_harness/.

const repoRoot = join(process.cwd(), "../..");
const migrationsDir = join(repoRoot, "supabase/migrations");
const migrationName =
	"20261116213000_bord1085_secret_rpc_and_ops_table_grants.sql";
const migration = readFileSync(join(migrationsDir, migrationName), "utf8");
const verification = readFileSync(
	join(repoRoot, "supabase/verification/bord1085_security_grants.sql"),
	"utf8",
);

const SECRET_FUNCTIONS = [
	"sb_read_workspace_secret",
	"sb_resolve_workspace_by_verify_token",
	"read_workspace_secret",
	"resolve_workspace_by_verify_token",
] as const;
const SECRET_RPCS = [
	"sb_read_workspace_secret",
	"sb_resolve_workspace_by_verify_token",
] as const;
const OPS_TABLES = [
	"outbox_jobs",
	"webhook_events",
	"responder_runs",
	"messages",
	"audit_logs",
	"consent_events",
	"usage_stats",
] as const;
const SERVER_ONLY_TABLES = [
	"outbox_jobs",
	"webhook_events",
	"responder_runs",
] as const;

const stripSqlComments = (sql: string) =>
	sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");

const SOURCE_EXTENSIONS = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set([
	"node_modules",
	".next",
	".turbo",
	"dist",
	"build",
	"coverage",
	".git",
]);

const listSourceFiles = (dir: string): string[] => {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		if (SKIP_DIRS.has(entry)) continue;
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			out.push(...listSourceFiles(full));
		} else if (
			SOURCE_EXTENSIONS.test(entry) &&
			!/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry)
		) {
			out.push(full);
		}
	}
	return out;
};

const sourceFiles = [
	...listSourceFiles(join(repoRoot, "apps")),
	...listSourceFiles(join(repoRoot, "packages")),
].map((path) => ({ path, text: readFileSync(path, "utf8") }));

// Code that runs with a browser or user-scoped Supabase session: anything that is a client
// module or builds a client from the publishable key / the user's cookies.
const USER_SCOPED_MARKERS = [
	/^\s*["']use client["']/m,
	/createBrowserSupabaseClient|createBrowserClient\b/,
	/createServerSupabaseClient|createServerClient\b/,
	/createAnonClient\b/,
	/from\s+["']@repo\/auth\/client["']/,
	/from\s+["']@repo\/realtime["']/,
];
const userScopedFiles = sourceFiles.filter(({ text }) =>
	USER_SCOPED_MARKERS.some((marker) => marker.test(text)),
);

const tableAccess = (table: string) =>
	new RegExp(`\\.from\\(\\s*["'\`]${table}["'\`]\\s*\\)`);
const tableWrite = (table: string) =>
	new RegExp(
		`\\.from\\(\\s*["'\`]${table}["'\`]\\s*\\)[\\s\\S]{0,400}?\\.(insert|update|upsert|delete)\\(`,
	);
const realtimeOn = (table: string) =>
	new RegExp(`table:\\s*["'\`]${table}["'\`]`);
const rpcCall = (fn: string) => new RegExp(`\\.rpc\\(\\s*["'\`]${fn}["'\`]`);

const describeHits = (
	files: { path: string; text: string }[],
	pattern: RegExp,
) =>
	files
		.filter(({ text }) => pattern.test(text))
		.map(({ path }) => relative(repoRoot, path));

describe("BORD-1085 migration: secret-reading functions", () => {
	it("is a single transactional, catalog-guarded DO block", () => {
		expect(migration).toMatch(/^begin;$/m);
		expect(migration).toMatch(/^commit;$/m);
		expect(migration).toContain("set local lock_timeout");
		expect(migration).toContain("do $bord1085$");
		// drift-safe lookups instead of hard references
		expect(migration).toContain("left join pg_proc p");
		expect(migration).toContain("left join pg_class c");
		expect(migration).toContain("not present; skipped");
	});

	it("revokes EXECUTE on every secret-reading function from public, anon and authenticated", () => {
		for (const fn of SECRET_FUNCTIONS) {
			expect(migration).toContain(`'${fn}'`);
		}
		expect(migration).toContain(
			"execute format('revoke execute on function %s from %s', v_obj, v_grantees)",
		);
		expect(migration).toContain(
			"v_grantees := array_to_string(array['public'] || v_clients, ', ')",
		);
		expect(migration).toContain("where rolname in ('anon', 'authenticated')");
	});

	it("keeps service_role (and wrapper owners) able to execute and asserts it", () => {
		expect(migration).toContain(
			"where r.rolname in ('service_role', 'postgres')",
		);
		expect(migration).toContain(
			"execute format('grant execute on function %s to %I', v_obj, v_role)",
		);
		expect(migration).toContain("if v_after is distinct from v_before then");
	});

	it("pins search_path with pg_temp last and does not redefine function bodies", () => {
		expect(migration).toContain(
			"c_search_path constant text := 'app_private, vault, public, pg_temp'",
		);
		const code = stripSqlComments(migration);
		expect(code).not.toMatch(/create\s+(or\s+replace\s+)?function/i);
		expect(code).not.toMatch(/\bdrop\s+(function|table|policy|schema)\b/i);
	});

	it("never grants anything to anon, authenticated or PUBLIC", () => {
		const code = stripSqlComments(migration);
		expect(code).not.toMatch(
			/grant\s+[^;]*\bto\s+(public|anon|authenticated)\b/i,
		);
	});
});

describe("BORD-1085 migration: ops/queue/log tables", () => {
	it("covers the DB-06 tables", () => {
		for (const table of OPS_TABLES) {
			expect(migration).toMatch(
				new RegExp(`\\('${table}',\\s+(true|false)\\)`),
			);
		}
		for (const table of SERVER_ONLY_TABLES) {
			expect(migration).toMatch(new RegExp(`\\('${table}',\\s+false\\)`));
		}
	});

	it("revokes every write-type privilege, all anon access and server-only SELECT", () => {
		expect(migration).toContain(
			"v_write_privs text := 'insert, update, delete, truncate, references, trigger'",
		);
		expect(migration).toContain(
			"v_write_privs := v_write_privs || ', maintain'",
		);
		expect(migration).toContain(
			"execute format('revoke %s on table %s from %s', v_write_privs, v_obj, v_grantees)",
		);
		expect(migration).toContain(
			"execute format('revoke all on table %s from anon', v_obj)",
		);
		expect(migration).toContain(
			"execute format('revoke select on table %s from authenticated', v_obj)",
		);
		expect(migration).toContain(
			"has_any_column_privilege(v_role::name, t.oid, v_priv)",
		);
	});

	it("only alters the four PUBLIC 'Service role can ...' policies, and only while they apply to PUBLIC", () => {
		expect(migration).toContain("if pol.polroles = array[0::oid] then");
		expect(migration).toContain(
			"execute format('alter policy %I on public.%I to service_role', pol.policy_name, pol.tbl)",
		);
		for (const policy of [
			"Service role can insert audit logs",
			"Service role can manage audit logs",
			"Service role can manage consent events",
			"Service role can manage usage stats",
		]) {
			expect(migration).toContain(`'${policy}'`);
		}
	});
});

describe("BORD-1085 regression guard: later migrations", () => {
	const later = readdirSync(migrationsDir)
		.filter((name) => name.endsWith(".sql") && name > migrationName)
		.map((name) => ({
			name,
			code: stripSqlComments(readFileSync(join(migrationsDir, name), "utf8")),
		}));

	it("do not re-grant the secret functions to client roles", () => {
		for (const { name, code } of later) {
			for (const fn of SECRET_FUNCTIONS) {
				expect(code, `${name} grants ${fn} to a client role`).not.toMatch(
					new RegExp(
						`grant\\s+(execute|all)[^;]*${fn}[^;]*\\bto\\s+[^;]*\\b(public|anon|authenticated)\\b`,
						"i",
					),
				);
			}
		}
	});

	it("do not recreate a secret function without revoking client EXECUTE in the same file", () => {
		for (const { name, code } of later) {
			for (const fn of SECRET_RPCS) {
				if (
					new RegExp(
						`create\\s+(or\\s+replace\\s+)?function\\s+public\\.${fn}\\b`,
						"i",
					).test(code)
				) {
					expect(code, `${name} recreates ${fn}`).toMatch(
						new RegExp(
							`revoke\\s+(execute|all)[^;]*${fn}[^;]*from[^;]*\\banon\\b`,
							"i",
						),
					);
				}
			}
		}
	});

	it("do not grant write privileges on the ops tables to client roles", () => {
		for (const { name, code } of later) {
			for (const table of OPS_TABLES) {
				expect(code, `${name} grants writes on ${table}`).not.toMatch(
					new RegExp(
						`grant\\s+[^;]*\\b(all|insert|update|delete|truncate)\\b[^;]*\\bon\\s+(table\\s+)?(public\\.)?${table}\\b[^;]*\\bto\\s+[^;]*\\b(public|anon|authenticated)\\b`,
						"i",
					),
				);
			}
		}
	});
});

describe("BORD-1085 read-only verification script", () => {
	it("runs in a read-only transaction that is rolled back", () => {
		expect(verification).toMatch(/^begin transaction read only;$/m);
		expect(verification).toMatch(/^rollback;$/m);
	});

	it("contains no statement that changes state", () => {
		const code = stripSqlComments(verification).replace(/'[^']*'/g, "''");
		expect(code).not.toMatch(
			/\b(insert\s+into|update\s+\w+\s+set|delete\s+from|truncate|alter\s+(table|function|policy|role|default)|grant\s+\w|revoke\s+\w|create\s+(or\s+replace\s+|temp\s+|temporary\s+)?(table|function|view|policy|role|schema|index)|drop\s+\w|comment\s+on|security\s+label|vacuum|reindex|cluster|refresh)\b/i,
		);
		// it never calls the secret functions it inspects
		for (const fn of SECRET_FUNCTIONS) {
			expect(code).not.toMatch(new RegExp(`\\b${fn}\\s*\\(`));
		}
	});

	it("checks every function, table and client role and reports app_private.read_workspace_secret", () => {
		for (const fn of SECRET_FUNCTIONS) {
			expect(verification).toContain(`'${fn}'`);
		}
		for (const table of OPS_TABLES) {
			expect(verification).toContain(`('${table}',`);
		}
		expect(verification).toContain(
			"has_function_privilege(c.role_oid, f.oid, 'EXECUTE')",
		);
		expect(verification).toContain(
			"has_table_privilege(c.role_oid, t.oid, priv.p)",
		);
		expect(verification).toContain("'SECURITY DEFINER'");
		expect(verification).toContain("information_schema.role_table_grants");
		expect(verification).toContain("supabase_migrations.schema_migrations");
		expect(verification).toContain("'20261116213000'");
	});
});

describe("BORD-1085 grep proof: no browser or user-scoped caller", () => {
	it("finds the user-scoped client modules (sanity check for the scan)", () => {
		const paths = userScopedFiles.map(({ path }) => relative(repoRoot, path));
		expect(paths).toContain("packages/auth/client.ts");
		expect(paths).toContain("packages/auth/server.ts");
		expect(paths).toContain("apps/app/components/inbox-workspace.tsx");
	});

	it("no user-scoped module calls a secret RPC", () => {
		for (const fn of SECRET_RPCS) {
			expect(describeHits(userScopedFiles, rpcCall(fn))).toEqual([]);
		}
	});

	it("no user-scoped module writes an ops table", () => {
		for (const table of OPS_TABLES) {
			expect(describeHits(userScopedFiles, tableWrite(table))).toEqual([]);
		}
	});

	it("no user-scoped module reads or subscribes to a server-only table", () => {
		for (const table of SERVER_ONLY_TABLES) {
			expect(describeHits(userScopedFiles, tableAccess(table))).toEqual([]);
			expect(describeHits(userScopedFiles, realtimeOn(table))).toEqual([]);
		}
	});

	it("every secret RPC caller in app code uses the service-role admin client", () => {
		for (const fn of SECRET_RPCS) {
			for (const { path, text } of sourceFiles.filter(({ text }) =>
				rpcCall(fn).test(text),
			)) {
				expect(text, relative(repoRoot, path)).toContain("createAdminClient()");
			}
		}
	});
});
