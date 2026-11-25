/**
 * BORD-1113 (A8, C4) P4b: copy tenant secrets from Supabase Vault into KMS envelopes.
 *
 *   pnpm exec tsx packages/database/scripts/migrate-vault-to-kms.ts                # --dry-run (default)
 *   pnpm exec tsx packages/database/scripts/migrate-vault-to-kms.ts --execute \
 *     --kms-key-id alias/sb12-tenant-secrets [--verify-local] [--workspace-id <uuid> ...]
 *
 * Source: MIGRATION_SOURCE_DATABASE_URL (vault.decrypted_secrets joined with
 * app_private.workspace_secret_bindings). Target: MIGRATION_TARGET_DATABASE_URL, or the
 * source database when unset (app_private.tenant_secret_envelopes, migration
 * 20261118201300). Remote URLs must use sslmode=verify-full (add sslrootcert=<CA bundle> for
 * a private CA such as RDS or Supabase); no URL may carry host/hostaddr query parameters or
 * more than one sslmode (node-postgres honours a host= parameter and the last sslmode).
 *
 * --dry-run   counts per kind only; no decryption, no KMS call, no write.
 * --execute   one transaction per workspace; an envelope is written when it is missing or
 *             older than the binding's rotated_at (a Vault-side rotation), otherwise left
 *             alone. Each envelope is stamped updated_at = the rotated_at of the Vault value
 *             it encodes, and an existing envelope is replaced only by a strictly newer
 *             rotation (ON CONFLICT ... WHERE). So a rotation that commits after the
 *             snapshot is repaired by a re-run, re-runs are idempotent, and a kms-mode write
 *             (stamped now(), even one that lands between the check and the write) is never
 *             overwritten.
 *             Requires an explicit --kms-key-id. KMS: GenerateDataKey only (migrator role
 *             via the SDK default credential chain), region TENANT_SECRETS_AWS_REGION
 *             (default eu-south-1).
 * --verify-local  before each write, decrypt the new envelope with the still-held
 *             plaintext data key and compare with the Vault plaintext; any mismatch aborts.
 *
 * Prints counts per kind only: never a secret, a workspace id or a URL. Plaintext data keys
 * are zeroed after use. Written and tested on the T1 harness with a fake KMS; NOT run
 * against any cloud database in BORD-1113 (the controller runs it at rehearsal).
 */
import { pathToFileURL } from "node:url";
import pg from "pg";
import { createAwsTenantSecretsKms } from "../src/tenant-secrets/aws-kms";
import { resolveTenantSecretsConfig } from "../src/tenant-secrets/config";
import {
	buildEncryptionContext,
	decryptWithDataKey,
	ENVELOPE_CONTEXT_VERSION,
	encryptWithDataKey,
	type TenantSecretsKms,
	verifyTokenLookupHash,
} from "../src/tenant-secrets/envelope";

type Env = Readonly<Record<string, string | undefined>>;

export type MigrationOptions = {
	readonly mode: "dry-run" | "execute";
	readonly verifyLocal: boolean;
	readonly kmsKeyId: string | undefined;
	readonly workspaceIds: readonly string[];
	readonly sourceUrl: string;
	readonly targetUrl: string;
	readonly sameDatabase: boolean;
};

export type KindCounts = {
	vault_secrets: number;
	missing_vault_secret: number;
	up_to_date: number;
	would_write: number;
	written: number;
	verified_local: number;
};

export type MigrationReport = {
	readonly mode: "dry-run" | "execute";
	readonly verify_local: boolean;
	readonly target: "source" | "separate";
	readonly workspaces: number;
	readonly kinds: Record<string, KindCounts>;
	readonly totals: KindCounts;
	readonly kms_generate_data_key_calls: number;
};

const USAGE =
	"usage: migrate-vault-to-kms.ts [--dry-run | --execute --kms-key-id <id>] [--verify-local] [--workspace-id <uuid> ...]";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
// node-postgres (pg-connection-string) lets a host= query parameter replace the URL host
// and applies the LAST sslmode, so both would bypass a check on the URL alone.
const HOST_OVERRIDE_PARAMS = ["host", "hostaddr"] as const;

/**
 * Refuses anything but a postgres URL that is local, or remote with sslmode=verify-full
 * (certificate and host name checked). Never echoes the URL.
 */
export const assertSafeDatabaseUrl = (raw: string, label: string): string => {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`${label} is not a valid URL`);
	}
	if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
		throw new Error(`${label} must be a postgres:// URL`);
	}
	if (HOST_OVERRIDE_PARAMS.some((key) => url.searchParams.has(key))) {
		throw new Error(
			`${label} must not carry host/hostaddr query parameters: put the host in the URL authority`,
		);
	}
	const sslmodes = url.searchParams.getAll("sslmode");
	if (sslmodes.length > 1) {
		throw new Error(`${label} must not repeat sslmode`);
	}
	if (LOCAL_HOSTS.has(url.hostname)) {
		return raw;
	}
	if (sslmodes[0] !== "verify-full") {
		throw new Error(
			`${label} points at a non-local host without sslmode=verify-full: add it (with sslrootcert=<CA bundle> for a private CA)`,
		);
	}
	return raw;
};

export const parseMigrationArgs = (
	argv: readonly string[],
	env: Env,
): MigrationOptions => {
	let execute = false;
	let dryRun = false;
	let verifyLocal = false;
	let kmsKeyId: string | undefined;
	const workspaceIds: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const value = () => {
			const next = argv[i + 1];
			if (!next || next.startsWith("--"))
				throw new Error(`${arg} needs a value. ${USAGE}`);
			i += 1;
			return next;
		};
		switch (arg) {
			case "--dry-run":
				dryRun = true;
				break;
			case "--execute":
				execute = true;
				break;
			case "--verify-local":
				verifyLocal = true;
				break;
			case "--kms-key-id":
				kmsKeyId = value();
				break;
			case "--workspace-id": {
				const id = value().toLowerCase();
				if (!UUID.test(id)) throw new Error("--workspace-id must be a UUID");
				workspaceIds.push(id);
				break;
			}
			default:
				throw new Error(`unknown argument. ${USAGE}`);
		}
	}
	if (execute && dryRun) {
		throw new Error(`--dry-run and --execute are exclusive. ${USAGE}`);
	}
	if (execute && !kmsKeyId) {
		throw new Error(`--execute needs an explicit --kms-key-id. ${USAGE}`);
	}
	if (kmsKeyId) {
		// same validation as the runtime backend (vault_kms_config_error on a bad id)
		resolveTenantSecretsConfig({ ...env, TENANT_SECRETS_KMS_KEY_ID: kmsKeyId });
	}
	const source = env.MIGRATION_SOURCE_DATABASE_URL?.trim();
	if (!source) {
		throw new Error("MIGRATION_SOURCE_DATABASE_URL is not set");
	}
	const sourceUrl = assertSafeDatabaseUrl(
		source,
		"MIGRATION_SOURCE_DATABASE_URL",
	);
	const target = env.MIGRATION_TARGET_DATABASE_URL?.trim();
	const targetUrl = target
		? assertSafeDatabaseUrl(target, "MIGRATION_TARGET_DATABASE_URL")
		: sourceUrl;
	return {
		mode: execute ? "execute" : "dry-run",
		verifyLocal,
		kmsKeyId,
		workspaceIds,
		sourceUrl,
		targetUrl,
		sameDatabase: targetUrl === sourceUrl,
	};
};

type SourceRow = {
	readonly workspace_id: string;
	readonly secret_kind: string;
	readonly rotated_at: string;
	readonly has_vault_secret: boolean;
	readonly secret: string | null;
};

const emptyCounts = (): KindCounts => ({
	vault_secrets: 0,
	missing_vault_secret: 0,
	up_to_date: 0,
	would_write: 0,
	written: 0,
	verified_local: 0,
});

// Dry-run never selects decrypted_secret; execute does, inside a read-only transaction.
const sourceQuery = (decrypt: boolean) => `
	select b.workspace_id::text as workspace_id,
	       b.secret_kind,
	       b.rotated_at::text as rotated_at,
	       (s.id is not null) as has_vault_secret,
	       ${decrypt ? "ds.decrypted_secret" : "null::text"} as secret
	  from app_private.workspace_secret_bindings b
	  left join vault.secrets s on s.id = b.vault_secret_id
	  ${decrypt ? "left join vault.decrypted_secrets ds on ds.id = b.vault_secret_id" : ""}
	 where b.vault_secret_id is not null
	   and (cardinality($1::uuid[]) = 0 or b.workspace_id = any($1::uuid[]))
	 order by b.workspace_id, b.secret_kind`;

// up_to_date when the envelope encodes the binding's last rotation or a newer write:
// migrated envelopes carry the source rotated_at, kms-mode writes stamp now() on both rows.
const ENVELOPE_STATE_SQL = `
	select (e.updated_at >= $3::timestamptz) as up_to_date
	  from app_private.tenant_secret_envelopes e
	 where e.workspace_id = $1 and e.secret_kind = $2`;

// updated_at = $10 = the source binding's rotated_at (the Vault value this envelope
// encodes, not the run's clock). The WHERE makes the overwrite conditional: only a strictly
// newer rotation replaces an envelope, which also closes the check-then-write race (the
// FOR UPDATE freshness check locks nothing while the envelope is missing).
const UPSERT_SQL = `
	insert into app_private.tenant_secret_envelopes (
	  workspace_id, secret_kind, kms_key_arn, encrypted_data_key, iv, ciphertext, auth_tag,
	  context_version, lookup_sha256, updated_at
	) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz)
	on conflict (workspace_id, secret_kind) do update
	  set kms_key_arn = excluded.kms_key_arn,
	      encrypted_data_key = excluded.encrypted_data_key,
	      iv = excluded.iv,
	      ciphertext = excluded.ciphertext,
	      auth_tag = excluded.auth_tag,
	      context_version = excluded.context_version,
	      lookup_sha256 = excluded.lookup_sha256,
	      updated_by = null,
	      updated_at = excluded.updated_at
	  where app_private.tenant_secret_envelopes.updated_at < excluded.updated_at`;

export type MigrationDeps = {
	/** Defaults to the AWS adapter (SDK default chain = the migrator role). */
	readonly kms?: TenantSecretsKms;
	readonly env?: Env;
};

const connect = async (url: string) => {
	const client = new pg.Client({
		connectionString: url,
		application_name: "sb12-migrate-vault-to-kms",
	});
	await client.connect();
	return client;
};

export const runVaultToKmsMigration = async (
	options: MigrationOptions,
	deps: MigrationDeps = {},
): Promise<MigrationReport> => {
	const kinds: Record<string, KindCounts> = {};
	const counts = (kind: string) => {
		kinds[kind] ??= emptyCounts();
		return kinds[kind];
	};
	let kmsCalls = 0;

	const source = await connect(options.sourceUrl);
	let rows: SourceRow[];
	try {
		await source.query("begin transaction read only");
		rows = (
			await source.query<SourceRow>(sourceQuery(options.mode === "execute"), [
				options.workspaceIds,
			])
		).rows;
		await source.query("commit");
	} finally {
		await source.end();
	}

	const byWorkspace = new Map<string, SourceRow[]>();
	for (const row of rows) {
		const list = byWorkspace.get(row.workspace_id) ?? [];
		list.push(row);
		byWorkspace.set(row.workspace_id, list);
	}

	const kms =
		options.mode === "execute"
			? (deps.kms ??
				createAwsTenantSecretsKms(
					resolveTenantSecretsConfig({
						...(deps.env ?? process.env),
						TENANT_SECRETS_KMS_KEY_ID: options.kmsKeyId,
						VERCEL: undefined,
					}),
				))
			: undefined;

	const target = await connect(options.targetUrl);
	try {
		for (const [workspaceId, secrets] of byWorkspace) {
			if (options.mode === "dry-run") {
				for (const row of secrets) {
					const c = counts(row.secret_kind);
					if (!row.has_vault_secret) {
						c.missing_vault_secret += 1;
						continue;
					}
					c.vault_secrets += 1;
					const state = await target.query<{ up_to_date: boolean }>(
						ENVELOPE_STATE_SQL,
						[workspaceId, row.secret_kind, row.rotated_at],
					);
					if (state.rows[0]?.up_to_date) c.up_to_date += 1;
					else c.would_write += 1;
				}
				continue;
			}

			// --execute: one transaction per workspace
			await target.query("begin");
			try {
				for (const row of secrets) {
					const c = counts(row.secret_kind);
					const plaintext = row.secret?.trim() ?? "";
					if (!row.has_vault_secret || !plaintext) {
						c.missing_vault_secret += 1;
						continue;
					}
					c.vault_secrets += 1;
					const state = await target.query<{ up_to_date: boolean }>(
						`${ENVELOPE_STATE_SQL} for update`,
						[workspaceId, row.secret_kind, row.rotated_at],
					);
					if (state.rows[0]?.up_to_date) {
						c.up_to_date += 1;
						continue;
					}
					const context = buildEncryptionContext(workspaceId, row.secret_kind);
					kmsCalls += 1;
					const dataKey = await (kms as TenantSecretsKms).generateDataKey({
						keyId: options.kmsKeyId as string,
						encryptionContext: context,
					});
					try {
						const sealed = encryptWithDataKey(
							dataKey.plaintext,
							context,
							plaintext,
						);
						if (options.verifyLocal) {
							const roundTrip = decryptWithDataKey(
								dataKey.plaintext,
								context,
								sealed,
							);
							if (roundTrip !== plaintext) {
								throw new Error(
									"verify-local: envelope does not decrypt to the Vault value",
								);
							}
							c.verified_local += 1;
						}
						const upserted = await target.query(UPSERT_SQL, [
							workspaceId,
							row.secret_kind,
							dataKey.keyId,
							Buffer.from(dataKey.ciphertextBlob),
							sealed.iv,
							sealed.ciphertext,
							sealed.authTag,
							ENVELOPE_CONTEXT_VERSION,
							row.secret_kind === "meta-verify-token"
								? verifyTokenLookupHash(plaintext)
								: null,
							row.rotated_at,
						]);
						// 0 rows: an envelope at least as new landed after the check (a
						// kms-mode write) and was kept.
						if (upserted.rowCount === 1) c.written += 1;
						else c.up_to_date += 1;
					} finally {
						dataKey.plaintext.fill(0);
					}
				}
				await target.query("commit");
			} catch (error) {
				await target.query("rollback").catch(() => undefined);
				throw error;
			}
		}
	} finally {
		await target.end();
	}

	const totals = emptyCounts();
	for (const c of Object.values(kinds)) {
		for (const key of Object.keys(totals) as (keyof KindCounts)[]) {
			totals[key] += c[key];
		}
	}
	return {
		mode: options.mode,
		verify_local: options.verifyLocal,
		target: options.sameDatabase ? "source" : "separate",
		workspaces: byWorkspace.size,
		kinds: Object.fromEntries(
			Object.entries(kinds).sort(([a], [b]) => (a < b ? -1 : 1)),
		),
		totals,
		kms_generate_data_key_calls: kmsCalls,
	};
};

/** CLI entry. Prints counts only; on failure the error class/code only (no values). */
export const main = async (
	argv: readonly string[],
	env: Env,
	deps: MigrationDeps & { readonly log?: (line: string) => void } = {},
): Promise<number> => {
	const log = deps.log ?? ((line: string) => console.log(line));
	let options: MigrationOptions;
	try {
		options = parseMigrationArgs(argv, env);
	} catch (error) {
		log(
			`refused: ${error instanceof Error ? error.message : "invalid arguments"}`,
		);
		return 2;
	}
	try {
		const report = await runVaultToKmsMigration(options, { ...deps, env });
		log(JSON.stringify(report, null, 2));
		return 0;
	} catch (error) {
		const code = (error as { code?: unknown })?.code;
		const isVerify =
			error instanceof Error && error.message.startsWith("verify-local:");
		log(
			`failed: ${isVerify ? "verify-local mismatch" : error instanceof Error ? error.name : "error"}${
				typeof code === "string" ? ` (${code})` : ""
			}; committed workspaces stay migrated, re-run is idempotent`,
		);
		return 1;
	}
};

const invokedDirectly =
	typeof process.argv[1] === "string" &&
	import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
	main(process.argv.slice(2), process.env).then((code) => {
		process.exitCode = code;
	});
}
