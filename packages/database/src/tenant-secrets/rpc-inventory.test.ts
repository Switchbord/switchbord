import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { TENANT_SECRET_RPCS } from "./kms-store";

// BORD-1113 (PLT-01 lesson): static guards for the tenant-secret RPCs. The
// real grant behaviour is proven through PostgREST in
// pg-tests/tenant-secrets-kms.pg-test.ts.
const repoRoot = join(process.cwd(), "../..");
const migrationPath =
	"supabase/migrations/20261118201300_tenant_secret_envelopes.sql";
const migration = readFileSync(join(repoRoot, migrationPath), "utf8");
const code = migration.replace(/--[^\n]*/g, "");

const SIGNATURES: Record<(typeof TENANT_SECRET_RPCS)[number], string> = {
	sb_tenant_secret_read: "uuid, text, text",
	sb_tenant_secret_upsert:
		"uuid, text, text, text, text, text, text, smallint, text, text, uuid",
	sb_tenant_secret_list_bindings: "uuid",
	sb_tenant_secret_update_validation: "uuid, text, text, text, text, jsonb",
	sb_tenant_secret_resolve_verify_token: "text",
};

const functionChunk = (fn: string): string => {
	const start = code.indexOf(`create or replace function public.${fn}(`);
	expect(start, `${fn} is created`).toBeGreaterThanOrEqual(0);
	const end = code.indexOf("$$;", start);
	return code.slice(start, end);
};

describe("tenant secret migration (static)", () => {
	it("is one transaction with lock/statement timeouts and no destructive statement", () => {
		expect(code).toMatch(/^begin;$/m);
		expect(code).toMatch(/^commit;$/m);
		expect(code).toContain("set local lock_timeout");
		expect(code).not.toMatch(
			/\b(drop\s+(table|function|schema|index|policy|column|constraint|trigger|view|type)|truncate|delete\s+from)\b/i,
		);
		// the only DROP is the additive NOT NULL relaxation on the bindings table
		expect(code.match(/\bdrop\b/gi)).toHaveLength(1);
		expect(code).toContain(
			"alter table app_private.workspace_secret_bindings\n  alter column vault_secret_id drop not null;",
		);
	});

	it("creates every RPC as SECURITY DEFINER, empty search_path, in-function service_role check first", () => {
		for (const fn of TENANT_SECRET_RPCS) {
			const chunk = functionChunk(fn);
			expect(chunk, fn).toMatch(/\bsecurity definer\b/);
			expect(chunk, fn).toContain("set search_path = ''");
			expect(chunk, fn).toContain(
				"if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),",
			);
			expect(chunk, fn).toContain(
				"nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',",
			);
			expect(chunk, fn).toContain("'') <> 'service_role' then");
			// the check runs before anything else in the body
			expect(chunk.indexOf("<> 'service_role' then")).toBeLessThan(
				chunk.search(/\b(insert|update|select e\.|return)\b/),
			);
		}
	});

	it("revokes every RPC from PUBLIC, anon and authenticated and grants only service_role", () => {
		for (const fn of TENANT_SECRET_RPCS) {
			const sig = `public.${fn}(${SIGNATURES[fn]})`;
			expect(code).toContain(
				`revoke all on function ${sig} from public, anon, authenticated;`,
			);
			expect(code).toContain(
				`grant execute on function ${sig} to service_role;`,
			);
		}
		expect(code).not.toMatch(
			/grant\s+[^;]*\bto\s+[^;]*\b(public|anon|authenticated)\b/i,
		);
	});

	it("keeps both tables private: RLS on, no client or service_role table privileges", () => {
		for (const table of ["tenant_secret_envelopes", "tenant_secret_reads"]) {
			expect(code).toContain(
				`alter table app_private.${table} enable row level security;`,
			);
			expect(code).toContain(
				`revoke all on table app_private.${table} from public, anon, authenticated, service_role;`,
			);
		}
	});
});

const SKIP_DIRS = new Set([
	"node_modules",
	".next",
	".turbo",
	"dist",
	"build",
	"coverage",
	".git",
]);
const listSources = (dir: string): string[] =>
	readdirSync(dir).flatMap((entry) => {
		if (SKIP_DIRS.has(entry)) return [];
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) return listSources(full);
		return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry) &&
			!/\.(test|spec|pg-test)\.[cm]?[jt]sx?$/.test(entry)
			? [full]
			: [];
	});

describe("tenant secret RPC call sites (static)", () => {
	it("only the KMS store names the tenant-secret RPCs (server-only, service-role client)", () => {
		const hits = ["apps", "packages", "scripts"]
			.flatMap((dir) => listSources(join(repoRoot, dir)))
			.filter((path) => {
				const text = readFileSync(path, "utf8");
				return TENANT_SECRET_RPCS.some((fn) => text.includes(`"${fn}"`));
			})
			.map((path) => relative(repoRoot, path));
		expect(hits).toEqual(["packages/database/src/tenant-secrets/kms-store.ts"]);
		const store = readFileSync(
			join(repoRoot, "packages/database/src/tenant-secrets/kms-store.ts"),
			"utf8",
		);
		expect(store).toContain("deps.client ?? createAdminClient");
		expect(store).not.toMatch(/["']use client["']/);
	});
});
