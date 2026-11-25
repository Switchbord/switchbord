import pg from "pg";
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
	it("accepts local URLs and remote URLs with sslmode=verify-full", () => {
		for (const url of [
			LOCAL,
			"postgres://u@localhost/db",
			"postgres://u@localhost/db?sslmode=disable",
			"postgres://u@[::1]:5432/db",
			"postgres://u@db.example.test:5432/db?sslmode=verify-full",
			"postgres://u@db.example.test:5432/db?sslmode=verify-full&sslrootcert=/etc/ssl/ca.pem",
		]) {
			expect(assertSafeDatabaseUrl(url, "X")).toBe(url);
		}
	});

	it("refuses remote URLs without TLS and non-postgres URLs, without echoing them", () => {
		for (const url of [
			"postgres://u:pw-not-real@db.example.test:5432/db",
			"postgres://u@db.example.test:5432/db?sslmode=disable",
			"postgres://u@db.example.test:5432/db?sslmode=prefer",
			// TLS without certificate or host name checks
			"postgres://u@db.example.test:5432/db?sslmode=require",
			"postgres://u@db.example.test:5432/db?sslmode=verify-ca",
			"postgres://u@db.example.test:5432/db?sslmode=no-verify",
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

	// Review #1636 NOTE 1: node-postgres lets a host= query parameter replace the URL host
	// and applies the LAST sslmode, so both bypassed a check on the URL alone.
	const BYPASSES = [
		"postgres://u@localhost/db?host=db.example.test",
		"postgres://u@127.0.0.1/db?hostaddr=192.0.2.10",
		"postgres://u@localhost/db?%68ost=db.example.test",
		"postgres://u@db.example.test/db?sslmode=verify-full&host=other.example.test",
		"postgres://u@db.example.test/db?sslmode=require&sslmode=disable",
		"postgres://u@db.example.test/db?sslmode=verify-full&sslmode=no-verify",
		"postgres://u@localhost/db?sslmode=disable&sslmode=disable",
	];

	it("refuses host/hostaddr query parameters and a repeated sslmode, without echoing the URL", () => {
		for (const url of BYPASSES) {
			let message = "";
			try {
				assertSafeDatabaseUrl(url, "MIGRATION_TARGET_DATABASE_URL");
			} catch (error) {
				message = (error as Error).message;
			}
			expect(message, url).toMatch(/^MIGRATION_TARGET_DATABASE_URL /);
			expect(message).not.toContain("example.test");
			expect(message).not.toContain("192.0.2.10");
		}
	});

	it("every URL it accepts makes node-postgres connect locally or with verified TLS", () => {
		const local = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
		const candidates = [
			...BYPASSES,
			LOCAL,
			"postgres://u@localhost/db?sslmode=disable",
			"postgres://u@db.example.test/db",
			"postgres://u@db.example.test/db?sslmode=require",
			"postgres://u@db.example.test/db?uselibpqcompat=true&sslmode=require",
			"postgres://u@db.example.test/db?sslmode=verify-full",
			"postgres://u@db.example.test/db?sslmode=verify-full&ssl=0",
			"postgres://u@db.example.test/db?uselibpqcompat=true&sslmode=verify-full",
		];
		let accepted = 0;
		for (const url of candidates) {
			try {
				assertSafeDatabaseUrl(url, "X");
			} catch {
				continue;
			}
			accepted += 1;
			// pg parses the URL with pg-connection-string, exactly as connect() would
			const parsed = new pg.Client({ connectionString: url }) as unknown as {
				host: string;
				ssl: unknown;
			};
			const ssl = parsed.ssl as {
				rejectUnauthorized?: boolean;
				checkServerIdentity?: unknown;
			} | null;
			const verifiedTls =
				typeof ssl === "object" &&
				ssl !== null &&
				ssl.rejectUnauthorized !== false &&
				ssl.checkServerIdentity === undefined;
			expect(local.has(parsed.host) || verifiedTls, url).toBe(true);
		}
		expect(accepted).toBe(5);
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
