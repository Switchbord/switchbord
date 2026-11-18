// BORD-1113 P4b: the Vault->KMS migration script on the T1 harness: real supabase_vault
// secrets (vault.create_secret) + bindings in, KMS envelopes out (fake KMS, no AWS call),
// read back through the P4a backend over real PostgREST. Synthetic values only.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
	main,
	parseMigrationArgs,
	runVaultToKmsMigration,
} from "../scripts/migrate-vault-to-kms";
import { createKmsTenantSecretStore } from "../src/tenant-secrets";
import {
	createFakeTenantSecretsKms,
	FAKE_KMS_KEY_ALIAS,
	type FakeTenantSecretsKms,
} from "../src/tenant-secrets/fake-kms";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	seedWorkspace,
} from "./harness";

const pool = createPool(5);
const workspaces: string[] = [];
const vaultIds: string[] = [];
const fixture = (label: string) =>
	`synthetic-${label}-${randomUUID().slice(0, 8)}`;

afterAll(async () => {
	await pool.query(
		"delete from app_private.tenant_secret_reads where workspace_id = any($1::uuid[])",
		[workspaces],
	);
	for (const id of workspaces) await dropWorkspace(pool, id);
	// harness-only cleanup of the synthetic Vault rows (ignored if the role may not delete)
	await pool
		.query("delete from vault.secrets where id = any($1::uuid[])", [vaultIds])
		.catch(() => undefined);
	await pool.end();
});

const createVaultBinding = async (
	workspaceId: string,
	kind: string,
	value: string,
): Promise<string> => {
	const created = await pool.query<{ id: string }>(
		"select vault.create_secret($1, $2, 'pg harness synthetic') as id",
		[value, `pgh_${randomUUID()}`],
	);
	const id = created.rows[0].id;
	vaultIds.push(id);
	await pool.query(
		`insert into app_private.workspace_secret_bindings
		   (workspace_id, secret_kind, vault_secret_id, masked_hint)
		 values ($1, $2, $3, '••••' || right($4, 4))`,
		[workspaceId, kind, id, value],
	);
	return id;
};

/** Two workspaces: 3 + 1 Vault secrets and one binding whose Vault row is gone. */
const seedVault = async () => {
	const a = (await seedWorkspace(pool)).workspaceId;
	const b = (await seedWorkspace(pool)).workspaceId;
	workspaces.push(a, b);
	const values = {
		accessToken: fixture("meta-token"),
		verifyToken: fixture("verify"),
		openai: fixture("openai"),
		groq: fixture("groq"),
	};
	await createVaultBinding(a, "meta-access-token", values.accessToken);
	await createVaultBinding(a, "meta-verify-token", values.verifyToken);
	await createVaultBinding(a, "openai-api-key", values.openai);
	await createVaultBinding(b, "groq-api-key", values.groq);
	await pool.query(
		`insert into app_private.workspace_secret_bindings (workspace_id, secret_kind, vault_secret_id)
		 values ($1, 'anthropic-api-key', $2)`,
		[b, randomUUID()],
	);
	return { a, b, values };
};

const envFor = (): Record<string, string> => ({
	MIGRATION_SOURCE_DATABASE_URL: process.env.PG_TEST_DATABASE_URL ?? "",
});

const run = async (argv: string[], ids: string[], kms: FakeTenantSecretsKms) =>
	runVaultToKmsMigration(
		parseMigrationArgs(
			[...argv, ...ids.flatMap((id) => ["--workspace-id", id])],
			envFor(),
		),
		{ kms },
	);

const EXECUTE = [
	"--execute",
	"--kms-key-id",
	FAKE_KMS_KEY_ALIAS,
	"--verify-local",
];

const envelopeRows = async (ids: string[]) =>
	(
		await pool.query<{
			workspace_id: string;
			secret_kind: string;
			ciphertext: Buffer;
			updated_at: string;
		}>(
			`select workspace_id::text, secret_kind, ciphertext, updated_at::text
			   from app_private.tenant_secret_envelopes
			  where workspace_id = any($1::uuid[]) order by workspace_id, secret_kind`,
			[ids],
		)
	).rows;

const backend = (kms: FakeTenantSecretsKms) => {
	const admin = createRestClient("service_role");
	return createKmsTenantSecretStore({
		client: () => admin,
		kms: () => kms,
		env: () => ({
			TENANT_SECRETS_KMS_KEY_ID: FAKE_KMS_KEY_ALIAS,
			TENANT_SECRETS_READER: "script",
		}),
	});
};

describe("migrate-vault-to-kms on the T1 harness (real supabase_vault, fake KMS)", () => {
	it("dry-run (the default) counts per kind and writes nothing, without KMS", async () => {
		const { a, b } = await seedVault();
		const kms = createFakeTenantSecretsKms();
		const report = await run([], [a, b], kms);
		expect(report).toMatchObject({
			mode: "dry-run",
			workspaces: 2,
			kms_generate_data_key_calls: 0,
			totals: {
				vault_secrets: 4,
				missing_vault_secret: 1,
				would_write: 4,
				written: 0,
			},
		});
		expect(report.kinds["meta-access-token"]).toMatchObject({
			vault_secrets: 1,
			would_write: 1,
		});
		expect(kms.calls).toEqual({ generateDataKey: 0, decrypt: 0 });
		expect(await envelopeRows([a, b])).toEqual([]);
	});

	it("execute writes verified envelopes that read back through the P4a backend; a re-run is a no-op", async () => {
		const { a, b, values } = await seedVault();
		const kms = createFakeTenantSecretsKms();
		const first = await run(EXECUTE, [a, b], kms);
		expect(first.totals).toEqual({
			vault_secrets: 4,
			missing_vault_secret: 1,
			up_to_date: 0,
			would_write: 0,
			written: 4,
			verified_local: 4,
		});
		expect(first.kms_generate_data_key_calls).toBe(4);
		expect(
			kms.issuedPlaintextKeys.every((key) => key.every((byte) => byte === 0)),
		).toBe(true);

		const afterFirst = await envelopeRows([a, b]);
		expect(afterFirst.map((r) => r.secret_kind)).toEqual(
			a < b
				? [
						"meta-access-token",
						"meta-verify-token",
						"openai-api-key",
						"groq-api-key",
					]
				: [
						"groq-api-key",
						"meta-access-token",
						"meta-verify-token",
						"openai-api-key",
					],
		);
		for (const row of afterFirst) {
			for (const value of Object.values(values)) {
				expect(row.ciphertext.includes(Buffer.from(value))).toBe(false);
			}
		}

		const store = backend(kms);
		await expect(
			store.read({ workspaceId: a, kind: "meta-access-token" }),
		).resolves.toBe(values.accessToken);
		await expect(
			store.read({ workspaceId: a, kind: "openai-api-key" }),
		).resolves.toBe(values.openai);
		await expect(
			store.read({ workspaceId: b, kind: "groq-api-key" }),
		).resolves.toBe(values.groq);
		await expect(
			store.resolveWorkspaceByVerifyToken(values.verifyToken),
		).resolves.toBe(a);
		// binding metadata is untouched by the migration
		const bindings = await pool.query(
			`select count(*)::int as n from app_private.workspace_secret_bindings
			  where workspace_id = any($1::uuid[]) and vault_secret_id is not null`,
			[[a, b]],
		);
		expect(bindings.rows[0].n).toBe(5);

		const second = await run(EXECUTE, [a, b], kms);
		expect(second.totals).toMatchObject({ up_to_date: 4, written: 0 });
		expect(second.kms_generate_data_key_calls).toBe(0);
		expect(await envelopeRows([a, b])).toEqual(afterFirst);
	});

	it("re-encrypts after a Vault-side rotation but never overwrites a kms-mode write", async () => {
		const { a } = await seedVault();
		const kms = createFakeTenantSecretsKms();
		await run(EXECUTE, [a], kms);

		// Vault path rotation (what storeWorkspaceSecret does with VAULT_BACKEND=supabase)
		const rotated = fixture("openai-rotated");
		await pool.query(
			`select vault.update_secret(b.vault_secret_id, $3)
			   from app_private.workspace_secret_bindings b
			  where b.workspace_id = $1 and b.secret_kind = $2`,
			[a, "openai-api-key", rotated],
		);
		await pool.query(
			`update app_private.workspace_secret_bindings
			    set rotated_at = timezone('utc', now()), updated_at = timezone('utc', now())
			  where workspace_id = $1 and secret_kind = 'openai-api-key'`,
			[a],
		);
		// kms-mode write through the P4a backend (newer than the Vault value)
		const store = backend(kms);
		const kmsWritten = fixture("meta-token-kms");
		await store.store({
			workspaceId: a,
			kind: "meta-access-token",
			secret: kmsWritten,
			maskedHint: "••••kms1",
		});

		const report = await run(EXECUTE, [a], kms);
		expect(report.kinds["openai-api-key"]).toMatchObject({
			written: 1,
			up_to_date: 0,
		});
		expect(report.kinds["meta-access-token"]).toMatchObject({
			written: 0,
			up_to_date: 1,
		});
		await expect(
			store.read({ workspaceId: a, kind: "openai-api-key" }),
		).resolves.toBe(rotated);
		await expect(
			store.read({ workspaceId: a, kind: "meta-access-token" }),
		).resolves.toBe(kmsWritten);
	});

	// Review #1636 BLOCKER 1 (reviewer's RED test): the up-front snapshot holds the old
	// plaintext; a rotation that commits before that workspace's transaction must not be
	// counted up_to_date by later runs.
	it("a Vault rotation between the snapshot and the per-workspace write is caught by a re-run", async () => {
		const [w1, w2] = [
			(await seedWorkspace(pool)).workspaceId,
			(await seedWorkspace(pool)).workspaceId,
		].sort();
		workspaces.push(w1, w2);
		await createVaultBinding(w1, "openai-api-key", fixture("w1"));
		const oldValue = fixture("w2-old");
		const newValue = fixture("w2-new");
		const w2Vault = await createVaultBinding(w2, "groq-api-key", oldValue);
		const base = createFakeTenantSecretsKms();
		let rotated = false;
		const kms = {
			...base,
			async generateDataKey(input: Parameters<typeof base.generateDataKey>[0]) {
				if (!rotated) {
					rotated = true; // what storeWorkspaceSecret (Vault path) does
					await pool.query("select vault.update_secret($1::uuid, $2::text)", [
						w2Vault,
						newValue,
					]);
					await pool.query(
						`update app_private.workspace_secret_bindings set rotated_at = timezone('utc', now())
						  where workspace_id = $1 and secret_kind = 'groq-api-key'`,
						[w2],
					);
				}
				return base.generateDataKey(input);
			},
		};
		await run(EXECUTE, [w1, w2], kms as never);
		const second = await run(EXECUTE, [w1, w2], base);
		expect(second.kinds["groq-api-key"]).toMatchObject({ written: 1 });
		await expect(
			backend(base).read({ workspaceId: w2, kind: "groq-api-key" }),
		).resolves.toBe(newValue);
	});

	// The freshness check is check-then-write: FOR UPDATE on a missing envelope locks
	// nothing, so a kms-mode write can commit between the check and the upsert.
	it("a kms-mode write that lands between the freshness check and the upsert is never overwritten", async () => {
		const w = (await seedWorkspace(pool)).workspaceId;
		workspaces.push(w);
		await createVaultBinding(w, "openai-api-key", fixture("openai-vault"));
		const base = createFakeTenantSecretsKms();
		const store = backend(base);
		const kmsWritten = fixture("openai-kms");
		let raced = false;
		const kms = {
			...base,
			async generateDataKey(input: Parameters<typeof base.generateDataKey>[0]) {
				if (!raced) {
					raced = true; // the check already found no envelope for (w, openai-api-key)
					await store.store({
						workspaceId: w,
						kind: "openai-api-key",
						secret: kmsWritten,
						maskedHint: "••••kms2",
					});
				}
				return base.generateDataKey(input);
			},
		};
		const report = await run(EXECUTE, [w], kms as never);
		expect(report.kinds["openai-api-key"]).toMatchObject({
			written: 0,
			up_to_date: 1,
		});
		expect(report.kms_generate_data_key_calls).toBe(1);
		await expect(
			store.read({ workspaceId: w, kind: "openai-api-key" }),
		).resolves.toBe(kmsWritten);

		const again = await run(EXECUTE, [w], base);
		expect(again.kinds["openai-api-key"]).toMatchObject({
			written: 0,
			up_to_date: 1,
		});
		expect(again.kms_generate_data_key_calls).toBe(0);
		await expect(
			store.read({ workspaceId: w, kind: "openai-api-key" }),
		).resolves.toBe(kmsWritten);
	});

	it("the CLI prints counts only and refuses to write without --execute and --kms-key-id", async () => {
		const { a, b, values } = await seedVault();
		const kms = createFakeTenantSecretsKms();
		const lines: string[] = [];
		const ids = [a, b].flatMap((id) => ["--workspace-id", id]);
		expect(
			await main(["--execute", ...ids], envFor(), {
				kms,
				log: (l) => lines.push(l),
			}),
		).toBe(2);
		expect(
			await main([...ids], envFor(), { kms, log: (l) => lines.push(l) }),
		).toBe(0);
		expect(await envelopeRows([a, b])).toEqual([]);
		expect(
			await main([...EXECUTE, ...ids], envFor(), {
				kms,
				log: (l) => lines.push(l),
			}),
		).toBe(0);
		expect((await envelopeRows([a, b])).length).toBe(4);
		const output = lines.join("\n");
		for (const secret of [
			...Object.values(values),
			a,
			b,
			process.env.PG_TEST_DATABASE_URL ?? "-",
		]) {
			expect(output).not.toContain(secret);
		}
		expect(JSON.parse(lines[2] ?? "{}")).toMatchObject({
			mode: "execute",
			totals: { written: 4 },
		});
	});
});
