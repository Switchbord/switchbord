import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// F1 (review of #1669): static guards for the migration that makes the
// routing-relevant tables server-only for writes. The real-Postgres proof (a
// member JWT through PostgREST) is in pg-tests/phone-routing-ownership.pg-test.ts.

const repoRoot = join(process.cwd(), "../..");
const migration = readFileSync(
	join(
		repoRoot,
		"supabase/migrations/20261128000000_routing_tables_server_only_writes.sql",
	),
	"utf8",
);
const sql = migration.replace(/--[^\n]*/g, "");
const TABLES = [
	"channels",
	"whatsapp_provider_accounts",
	"phone_number_routing",
] as const;

describe("routing tables server-only migration", () => {
	it("covers channels, whatsapp_provider_accounts and phone_number_routing", () => {
		for (const table of TABLES) {
			expect(sql).toContain(`'${table}'`);
		}
	});

	it("replaces the FOR ALL policies with member-scoped FOR SELECT ones", () => {
		expect(sql).toContain("'channels workspace access'");
		expect(sql).toContain("'whatsapp_provider_accounts workspace access'");
		expect(sql).toMatch(/drop policy %I on %s/);
		expect(sql).toMatch(
			/create policy %I on %s for select to authenticated using \(app\.has_workspace_access\(workspace_id\)\)/,
		);
		expect(sql).not.toMatch(/for (all|insert|update|delete)\b/i);
	});

	it("revokes every write privilege from public, anon and authenticated, and grants nothing", () => {
		expect(sql).toMatch(
			/'insert, update, delete, truncate, references, trigger'/,
		);
		expect(sql).toMatch(/', maintain'/);
		expect(sql).toMatch(
			/revoke %s on table %s from public, anon, authenticated/,
		);
		expect(sql).toMatch(/revoke all on table %s from anon/);
		expect(sql).not.toMatch(/\bgrant\b/i);
	});

	it("is drift-safe: catalog lookup and NOTICE when a table is absent", () => {
		expect(sql).toMatch(/from pg_class c/);
		expect(sql).toMatch(/raise notice/);
		expect(migration).toMatch(/NOT APPLIED AUTOMATICALLY/);
	});

	it("locks one table per short transaction (never waits for a lock while holding one)", () => {
		const transactions = sql
			.split(/^begin;$/m)
			.slice(1)
			.map((chunk) => chunk.slice(0, chunk.indexOf("commit;")));
		expect(transactions).toHaveLength(TABLES.length);
		for (const [index, table] of TABLES.entries()) {
			const transaction = transactions[index];
			expect(transaction).toContain(`v_tbl constant text := '${table}'`);
			for (const other of TABLES.filter((name) => name !== table)) {
				expect(transaction).not.toContain(`'${other}'`);
			}
			const timeout = /set local lock_timeout = '(\d+)s'/.exec(transaction);
			expect(Number(timeout?.[1])).toBeGreaterThan(0);
			expect(Number(timeout?.[1])).toBeLessThanOrEqual(2);
		}
	});
});

// The migration assumes no browser or user-scoped client writes these tables.
const SOURCE = /\.(ts|tsx|js|jsx|mjs)$/;
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "dist", "build"]);
const walk = (dir: string, out: string[] = []): string[] => {
	for (const name of readdirSync(dir)) {
		if (SKIP_DIRS.has(name)) continue;
		const path = join(dir, name);
		const stat = statSync(path);
		if (stat.isDirectory()) walk(path, out);
		else if (SOURCE.test(name)) out.push(path);
	}
	return out;
};

describe("no client code touches the routing tables", () => {
	it("no 'use client' module (apps/app, apps/web, packages/*) reads or writes them", () => {
		const roots = ["apps/app", "apps/web", "apps/mobile", "packages"].map(
			(dir) => join(repoRoot, dir),
		);
		const offenders: string[] = [];
		for (const root of roots) {
			let files: string[] = [];
			try {
				files = walk(root);
			} catch {
				continue;
			}
			for (const file of files) {
				if (/\.test\.|__tests__|pg-tests/.test(file)) continue;
				const text = readFileSync(file, "utf8");
				if (!/^\s*["']use client["']/m.test(text)) continue;
				for (const table of TABLES) {
					if (text.includes(`.from("${table}")`)) {
						offenders.push(`${relative(repoRoot, file)}: ${table}`);
					}
				}
			}
		}
		expect(offenders).toEqual([]);
	});
});
