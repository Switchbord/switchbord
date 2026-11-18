import { describe, expect, it } from "vitest";
import {
	assertSafeDatabaseUrl,
	main,
	parseMigrationArgs,
} from "./migrate-vault-to-kms";

// BORD-1113 P4b: argument and URL guards of the Vault->KMS migration script.
// No database or KMS here; the end-to-end run is in
// pg-tests/tenant-secrets-vault-migration.pg-test.ts (T1 harness, fake KMS).
const LOCAL = "postgresql://postgres@127.0.0.1:55541/postgres";
const env = { MIGRATION_SOURCE_DATABASE_URL: LOCAL };

describe("parseMigrationArgs", () => {
	it("defaults to a dry run on the source database", () => {
		expect(parseMigrationArgs([], env)).toEqual({
			mode: "dry-run",
			verifyLocal: false,
			kmsKeyId: undefined,
			workspaceIds: [],
			sourceUrl: LOCAL,
			targetUrl: LOCAL,
			sameDatabase: true,
		});
	});

	it("refuses --execute without an explicit --kms-key-id", () => {
		expect(() => parseMigrationArgs(["--execute"], env)).toThrow(
			/--execute needs an explicit --kms-key-id/,
		);
		expect(
			parseMigrationArgs(
				[
					"--execute",
					"--kms-key-id",
					"alias/sb12-tenant-secrets",
					"--verify-local",
				],
				env,
			),
		).toMatchObject({
			mode: "execute",
			verifyLocal: true,
			kmsKeyId: "alias/sb12-tenant-secrets",
		});
	});

	it("rejects unknown flags, exclusive modes, bad key ids and bad workspace ids", () => {
		expect(() => parseMigrationArgs(["--force"], env)).toThrow(
			/unknown argument/,
		);
		expect(() => parseMigrationArgs(["--execute", "--dry-run"], env)).toThrow(
			/exclusive/,
		);
		expect(() =>
			parseMigrationArgs(["--execute", "--kms-key-id", "not a key"], env),
		).toThrow(/^vault_kms_config_error/);
		expect(() => parseMigrationArgs(["--workspace-id", "w1"], env)).toThrow(
			/must be a UUID/,
		);
		expect(() => parseMigrationArgs(["--kms-key-id"], env)).toThrow(
			/needs a value/,
		);
	});

	it("needs a source URL and uses MIGRATION_TARGET_DATABASE_URL when set", () => {
		expect(() => parseMigrationArgs([], {})).toThrow(
			/MIGRATION_SOURCE_DATABASE_URL is not set/,
		);
		const target = "postgresql://postgres@localhost:5432/target";
		expect(
			parseMigrationArgs([], { ...env, MIGRATION_TARGET_DATABASE_URL: target }),
		).toMatchObject({ targetUrl: target, sameDatabase: false });
	});
});

describe("assertSafeDatabaseUrl", () => {
	it("accepts local URLs and remote URLs with TLS", () => {
		for (const url of [
			LOCAL,
			"postgres://u@localhost/db",
			"postgres://u@[::1]:5432/db",
			"postgres://u@db.example.test:5432/db?sslmode=verify-full",
			"postgres://u@db.example.test:5432/db?sslmode=require",
		]) {
			expect(assertSafeDatabaseUrl(url, "X")).toBe(url);
		}
	});

	it("refuses remote URLs without TLS and non-postgres URLs, without echoing them", () => {
		for (const url of [
			"postgres://u:pw-not-real@db.example.test:5432/db",
			"postgres://u@db.example.test:5432/db?sslmode=disable",
			"postgres://u@db.example.test:5432/db?sslmode=prefer",
			"https://db.example.test",
			"not a url",
		]) {
			let message = "";
			try {
				assertSafeDatabaseUrl(url, "MIGRATION_SOURCE_DATABASE_URL");
			} catch (error) {
				message = (error as Error).message;
			}
			expect(message, url).toMatch(/^MIGRATION_SOURCE_DATABASE_URL /);
			expect(message).not.toContain("db.example.test");
			expect(message).not.toContain("pw-not-real");
		}
	});
});

describe("main", () => {
	it("refuses before connecting anywhere and exits 2", async () => {
		const lines: string[] = [];
		const code = await main(
			["--execute"],
			{ MIGRATION_SOURCE_DATABASE_URL: "postgres://u@db.example.test/db" },
			{ log: (line) => lines.push(line) },
		);
		expect(code).toBe(2);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/^refused: /);
		expect(lines[0]).not.toContain("db.example.test");
	});
});
