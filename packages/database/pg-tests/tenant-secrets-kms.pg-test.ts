// BORD-1113 (C4, PLT-01, PLT-13): VAULT_BACKEND=kms end to end on the T1 harness:
// real supabase-js -> PostgREST -> the tenant-secret RPCs, with a fake KMS (no AWS call).
// Synthetic secrets and random workspaces only.
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	_setKmsTenantSecretStoreForTests,
	createKmsTenantSecretStore,
	TENANT_SECRET_RPCS,
} from "../src/tenant-secrets";
import {
	createFakeTenantSecretsKms,
	type FakeTenantSecretsKms,
} from "../src/tenant-secrets/fake-kms";
import {
	_resetVaultSecretCache,
	invalidateWorkspaceSecret,
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	resolveWorkspaceByVerifyToken,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "../src/vault-store";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

const pool = createPool(5);
/** Synthetic secret values (never real data). */
const fixture = (label: string) => `synthetic-${label}`;
const seeded: SeededWorkspace[] = [];
let kms: FakeTenantSecretsKms;

const SIGNATURES: Record<(typeof TENANT_SECRET_RPCS)[number], string> = {
	sb_tenant_secret_read: "uuid, text, text",
	sb_tenant_secret_upsert:
		"uuid, text, text, text, text, text, text, smallint, text, text, uuid",
	sb_tenant_secret_list_bindings: "uuid",
	sb_tenant_secret_update_validation: "uuid, text, text, text, text, jsonb",
	sb_tenant_secret_resolve_verify_token: "text",
};

const rpcArgs = (
	workspaceId: string,
): Record<string, Record<string, unknown>> => ({
	sb_tenant_secret_read: {
		p_workspace_id: workspaceId,
		p_secret_kind: "meta-access-token",
		p_reader: "worker",
	},
	sb_tenant_secret_upsert: {
		p_workspace_id: workspaceId,
		p_secret_kind: "meta-access-token",
		p_kms_key_arn: "arn:aws:kms:eu-south-1:000000000000:key/synthetic",
		p_encrypted_data_key: Buffer.from("synthetic").toString("base64"),
		p_iv: Buffer.alloc(12).toString("base64"),
		p_ciphertext: Buffer.from("synthetic").toString("base64"),
		p_auth_tag: Buffer.alloc(16).toString("base64"),
		p_context_version: 1,
		p_lookup_sha256: null,
		p_masked_hint: "••••0000",
		p_actor_user_id: null,
	},
	sb_tenant_secret_list_bindings: { p_workspace_id: workspaceId },
	sb_tenant_secret_update_validation: {
		p_workspace_id: workspaceId,
		p_secret_kind: "meta-access-token",
		p_validation_status: "valid",
		p_last_error_code: null,
		p_last_error_message: null,
		p_last_validated_details: null,
	},
	sb_tenant_secret_resolve_verify_token: {
		p_lookup_sha256: Buffer.alloc(32).toString("base64"),
	},
});

const auditCount = async (workspaceId: string): Promise<number> => {
	const result = await pool.query<{ n: number }>(
		"select count(*)::int as n from app_private.tenant_secret_reads where workspace_id = $1",
		[workspaceId],
	);
	return result.rows[0].n;
};

const newWorkspace = async () => {
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	return ws.workspaceId;
};

beforeEach(() => {
	_resetVaultSecretCache();
	kms = createFakeTenantSecretsKms();
	const admin = createRestClient("service_role");
	_setKmsTenantSecretStoreForTests(
		createKmsTenantSecretStore({ client: () => admin, kms: () => kms }),
	);
	vi.stubEnv("VAULT_BACKEND", "kms");
	vi.stubEnv("DB_BACKEND", "bridge");
	vi.stubEnv("TENANT_SECRETS_READER", "script");
	// hasSupabaseConfig() only; the injected client talks to the harness PostgREST
	vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:1");
	vi.stubEnv("SUPABASE_SECRET_KEY", "pg-harness-unused");
	vi.stubEnv("SUPABASE_DB_URL", "");
	vi.stubEnv("SELF_HOSTED", "");
	vi.stubEnv("VERCEL", "");
});

afterEach(() => {
	_setKmsTenantSecretStoreForTests(undefined);
	vi.unstubAllEnvs();
});

afterAll(async () => {
	const ids = seeded.map((ws) => ws.workspaceId);
	await pool.query(
		"delete from app_private.tenant_secret_reads where workspace_id = any($1::uuid[])",
		[ids],
	);
	for (const id of ids) await dropWorkspace(pool, id);
	await pool.end();
});

describe("tenant-secret RPC grants (real PostgREST)", () => {
	it("anon and authenticated are denied every tenant-secret RPC; service_role is allowed", async () => {
		const workspaceId = await newWorkspace();
		for (const role of ["anon", "authenticated"] as const) {
			const client = createRestClient(role, { sub: workspaceId });
			for (const fn of TENANT_SECRET_RPCS) {
				const result = await client.rpc(
					fn as never,
					rpcArgs(workspaceId)[fn] as never,
				);
				expect(result.error?.message, `${role} -> ${fn}`).toMatch(
					/permission denied/i,
				);
			}
		}
		const admin = createRestClient("service_role");
		for (const fn of TENANT_SECRET_RPCS) {
			const result = await admin.rpc(
				fn as never,
				rpcArgs(workspaceId)[fn] as never,
			);
			expect(result.error, `service_role -> ${fn}`).toBeNull();
		}
	});

	it("the in-function role check rejects authenticated even when EXECUTE is granted", async () => {
		const workspaceId = await newWorkspace();
		const client = createRestClient("authenticated", { sub: workspaceId });
		for (const fn of TENANT_SECRET_RPCS) {
			const sig = `public.${fn}(${SIGNATURES[fn]})`;
			await pool.query(`grant execute on function ${sig} to authenticated`);
			try {
				const result = await client.rpc(
					fn as never,
					rpcArgs(workspaceId)[fn] as never,
				);
				expect(result.error?.message, fn).toMatch(
					/tenant_secret_rpc_forbidden: service_role required/,
				);
			} finally {
				await pool.query(
					`revoke execute on function ${sig} from authenticated`,
				);
			}
		}
		expect(await auditCount(workspaceId)).toBe(0);
	});

	it("no client role and not service_role holds a privilege on the envelope or audit table", async () => {
		const result = await pool.query<{
			role: string;
			tbl: string;
			priv: string;
		}>(
			`select r.role, t.tbl, p.priv
			   from unnest(array['anon', 'authenticated', 'service_role']) as r(role),
			        unnest(array['app_private.tenant_secret_envelopes', 'app_private.tenant_secret_reads']) as t(tbl),
			        unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as p(priv)
			  where has_table_privilege(r.role, t.tbl, p.priv)`,
		);
		expect(result.rows).toEqual([]);
	});

	it("the read RPC rejects a reader label outside the grammar", async () => {
		const workspaceId = await newWorkspace();
		const admin = createRestClient("service_role");
		const result = await admin.rpc(
			"sb_tenant_secret_read" as never,
			{
				...rpcArgs(workspaceId).sb_tenant_secret_read,
				p_reader: "someone@example.test",
			} as never,
		);
		expect(result.error?.message).toMatch(/tenant_secret_reader_invalid/);
		expect(await auditCount(workspaceId)).toBe(0);
	});
});

describe("VAULT_BACKEND=kms through vault-store (real PostgREST, fake KMS, no SUPABASE_DB_URL)", () => {
	it("stores an envelope + binding and reads it back with one audit row per store read", async () => {
		const workspaceId = await newWorkspace();
		const secret = "synthetic-meta-token-pg-0001";
		await storeWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			secret,
		});

		const envelope = await pool.query(
			`select kms_key_arn, octet_length(iv) as iv_len, octet_length(auth_tag) as tag_len,
			        context_version, lookup_sha256, position(convert_to($2, 'UTF8') in ciphertext) as leak
			   from app_private.tenant_secret_envelopes
			  where workspace_id = $1 and secret_kind = 'meta-access-token'`,
			[workspaceId, secret],
		);
		expect(envelope.rows).toEqual([
			{
				kms_key_arn: kms.keyArn,
				iv_len: 12,
				tag_len: 16,
				context_version: 1,
				lookup_sha256: null,
				leak: 0,
			},
		]);
		const binding = await pool.query(
			`select vault_secret_id, masked_hint, validation_status
			   from app_private.workspace_secret_bindings
			  where workspace_id = $1 and secret_kind = 'meta-access-token'`,
			[workspaceId],
		);
		expect(binding.rows).toEqual([
			{
				vault_secret_id: null,
				masked_hint: "••••0001",
				validation_status: "unknown",
			},
		]);

		await expect(
			readWorkspaceSecret({ workspaceId, kind: "meta-access-token" }),
		).resolves.toBe(secret);
		await expect(
			readWorkspaceSecret({ workspaceId, kind: "meta-access-token" }),
		).resolves.toBe(secret);
		expect(await auditCount(workspaceId)).toBe(1);
		expect(kms.calls.decrypt).toBe(1);

		invalidateWorkspaceSecret(workspaceId, "meta-access-token");
		await readWorkspaceSecret({ workspaceId, kind: "meta-access-token" });
		expect(await auditCount(workspaceId)).toBe(2);
		const readers = await pool.query<{ reader: string }>(
			"select distinct reader from app_private.tenant_secret_reads where workspace_id = $1",
			[workspaceId],
		);
		expect(readers.rows).toEqual([{ reader: "script" }]);
	});

	it("a read of a missing (workspace, kind) returns null and writes exactly one audit row; a hit writes exactly one", async () => {
		const workspaceId = await newWorkspace();
		const admin = createRestClient("service_role");
		const readsOf = async (kind: string) =>
			(
				await pool.query<{ reader: string }>(
					`select reader from app_private.tenant_secret_reads
					  where workspace_id = $1 and secret_kind = $2`,
					[workspaceId, kind],
				)
			).rows;
		const readRpc = (kind: string) =>
			admin.rpc(
				"sb_tenant_secret_read" as never,
				{
					p_workspace_id: workspaceId,
					p_secret_kind: kind,
					p_reader: "worker",
				} as never,
			);

		// Miss: nothing stored for (workspace, groq-api-key).
		const miss = await readRpc("groq-api-key");
		expect(miss.error).toBeNull();
		expect(miss.data).toBeNull();
		expect(await readsOf("groq-api-key")).toEqual([{ reader: "worker" }]);

		// Hit: the store itself writes no read row; one RPC read writes one.
		await storeWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			secret: fixture("meta-token-pg-0003"),
		});
		expect(await readsOf("meta-access-token")).toEqual([]);
		const hit = await readRpc("meta-access-token");
		expect(hit.error).toBeNull();
		expect(hit.data).toMatchObject({
			kms_key_arn: kms.keyArn,
			context_version: 1,
		});
		expect(await readsOf("meta-access-token")).toEqual([{ reader: "worker" }]);

		// Through vault-store: an allowMissing miss resolves undefined, audited once.
		await expect(
			readWorkspaceSecret({
				workspaceId,
				kind: "openai-api-key",
				allowMissing: true,
			}),
		).resolves.toBeUndefined();
		expect(await readsOf("openai-api-key")).toEqual([{ reader: "script" }]);
		expect(await auditCount(workspaceId)).toBe(3);
	});

	it("upsert is idempotent: one envelope and one binding per (workspace, kind); the last write wins", async () => {
		const workspaceId = await newWorkspace();
		for (const secret of [
			"synthetic-a-0001",
			"synthetic-a-0001",
			"synthetic-b-0002",
		]) {
			await storeWorkspaceSecret({
				workspaceId,
				kind: "openai-api-key",
				secret,
			});
		}
		const counts = await pool.query<{ envelopes: number; bindings: number }>(
			`select (select count(*)::int from app_private.tenant_secret_envelopes where workspace_id = $1) as envelopes,
			        (select count(*)::int from app_private.workspace_secret_bindings where workspace_id = $1) as bindings`,
			[workspaceId],
		);
		expect(counts.rows).toEqual([{ envelopes: 1, bindings: 1 }]);
		await expect(
			readWorkspaceSecret({ workspaceId, kind: "openai-api-key" }),
		).resolves.toBe("synthetic-b-0002");
		const [binding] = await listWorkspaceSecretBindings(workspaceId);
		expect(binding).toMatchObject({
			kind: "openai-api-key",
			maskedHint: "••••0002",
			validationStatus: "unknown",
		});
	});

	it("resolves a workspace by verify-token hash; other kinds carry no lookup hash", async () => {
		const workspaceId = await newWorkspace();
		const token = `synthetic-verify-${workspaceId}`;
		await storeWorkspaceSecret({
			workspaceId,
			kind: "meta-verify-token",
			secret: token,
		});
		await storeWorkspaceSecret({
			workspaceId,
			kind: "webhook-signing-secret",
			secret: `synthetic-signing-${workspaceId}`,
		});
		await expect(resolveWorkspaceByVerifyToken(token)).resolves.toBe(
			workspaceId,
		);
		await expect(
			resolveWorkspaceByVerifyToken(`${token}-other`),
		).resolves.toBeUndefined();
		const lookups = await pool.query(
			`select secret_kind, octet_length(lookup_sha256) as len
			   from app_private.tenant_secret_envelopes where workspace_id = $1 order by secret_kind`,
			[workspaceId],
		);
		expect(lookups.rows).toEqual([
			{ secret_kind: "meta-verify-token", len: 32 },
			{ secret_kind: "webhook-signing-secret", len: null },
		]);
		expect(kms.calls.decrypt).toBe(0);
	});

	it("lists bindings and records validation through the RPCs", async () => {
		const workspaceId = await newWorkspace();
		await storeWorkspaceSecret({
			workspaceId,
			kind: "groq-api-key",
			secret: fixture("groq-0009"),
		});
		await updateWorkspaceSecretValidation({
			workspaceId,
			kind: "groq-api-key",
			validationStatus: "invalid",
			lastErrorCode: "synthetic_error",
			errorMessage: "synthetic failure",
			validationDetails: { response_code: 401, endpoint: "/synthetic" },
		});
		const bindings = await listWorkspaceSecretBindings(workspaceId);
		expect(bindings).toHaveLength(1);
		expect(bindings[0]).toMatchObject({
			kind: "groq-api-key",
			maskedHint: "••••0009",
			validationStatus: "invalid",
			lastErrorCode: "synthetic_error",
			errorMessage: "synthetic failure",
			validationDetails: { response_code: 401, endpoint: "/synthetic" },
		});
		expect(bindings[0]?.lastValidatedAt).toEqual(expect.any(String));
		expect(bindings[0]?.rotatedAt).toEqual(expect.any(String));
	});

	it("a tampered or replayed envelope fails closed, even with allowMissing", async () => {
		const victim = await newWorkspace();
		const attacker = await newWorkspace();
		await storeWorkspaceSecret({
			workspaceId: victim,
			kind: "anthropic-api-key",
			secret: fixture("victim-0001"),
		});
		// replay the victim's envelope into another workspace (binding first: FK)
		await storeWorkspaceSecret({
			workspaceId: attacker,
			kind: "anthropic-api-key",
			secret: fixture("attacker-0002"),
		});
		await pool.query(
			`update app_private.tenant_secret_envelopes a
			    set encrypted_data_key = v.encrypted_data_key, iv = v.iv,
			        ciphertext = v.ciphertext, auth_tag = v.auth_tag
			   from app_private.tenant_secret_envelopes v
			  where v.workspace_id = $1 and v.secret_kind = 'anthropic-api-key'
			    and a.workspace_id = $2 and a.secret_kind = 'anthropic-api-key'`,
			[victim, attacker],
		);
		await expect(
			readWorkspaceSecret({
				workspaceId: attacker,
				kind: "anthropic-api-key",
				allowMissing: true,
			}),
		).rejects.toThrow(/^vault_/);

		await pool.query(
			`update app_private.tenant_secret_envelopes
			    set ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 1)
			  where workspace_id = $1 and secret_kind = 'anthropic-api-key'`,
			[victim],
		);
		await expect(
			readWorkspaceSecret({
				workspaceId: victim,
				kind: "anthropic-api-key",
				allowMissing: true,
			}),
		).rejects.toThrow(/^vault_envelope_decrypt_failed/);
	});
});
