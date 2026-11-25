import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1113 (C4): VAULT_BACKEND=kms through the public vault-store API. The
// service-role RPCs are served by an in-memory stand-in; the real SQL is
// covered by pg-tests/tenant-secrets-kms.pg-test.ts. Synthetic values only.
const rpcMock = vi.hoisted(() => vi.fn());
const pinClaims = vi.hoisted(() => new Set<number>());
const claimTable = (table: string) => {
	if (table !== "audit_logs") throw new Error(`Unexpected table ${table}`);
	return {
		insert: async ({ id }: { id: number }) => {
			if (pinClaims.has(id)) return { error: { code: "23505" } };
			pinClaims.add(id);
			return { error: null };
		},
		delete: () => ({
			eq: (_column: string, id: number) => ({
				eq: async () => {
					pinClaims.delete(id);
					return { error: null };
				},
			}),
		}),
	};
};
const createAdminClientMock = vi.hoisted(() =>
	vi.fn(() => ({ rpc: rpcMock, from: claimTable })),
);
const PoolMock = vi.hoisted(() =>
	vi.fn(function Pool() {
		throw new Error("pg.Pool must not be used by the kms backend");
	}),
);

vi.mock("./admin-client", () => ({
	createAdminClient: createAdminClientMock,
}));
vi.mock("pg", () => ({ Pool: PoolMock }));

import {
	_setKmsTenantSecretStoreForTests,
	createKmsTenantSecretStore,
} from "./tenant-secrets";
import {
	createFakeTenantSecretsKms,
	type FakeTenantSecretsKms,
} from "./tenant-secrets/fake-kms";
import {
	_resetVaultSecretCache,
	_setVaultSecretCacheClock,
	_setVaultSecretCacheTtls,
	invalidateWorkspaceSecret,
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	resolveOrCreateWorkspacePhonePin,
	resolveWorkspaceByVerifyToken,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "./vault-store";

const WS_A = "0f6c2a8e-3a52-4c1e-9d7b-0a1b2c3d4e5f";
const WS_B = "7d1e9b40-5c63-4f8a-8e2d-1f2e3d4c5b6a";
const SECRET = "synthetic-meta-token-0001";

type Row = Record<string, unknown>;
const db = {
	envelopes: new Map<string, Row>(),
	bindings: new Map<string, Row>(),
	reads: [] as Row[],
};
const rpcCalls = (fn: string) =>
	rpcMock.mock.calls.filter(([name]) => name === fn);

// Mirrors the SQL contract of supabase/migrations/20261118201300_tenant_secret_envelopes.sql.
const fakeRpc = async (fn: string, args: Row) => {
	const key = `${args.p_workspace_id}/${args.p_secret_kind}`;
	switch (fn) {
		case "sb_tenant_secret_upsert":
			db.envelopes.set(key, { ...args });
			db.bindings.set(key, {
				secret_kind: args.p_secret_kind,
				masked_hint: args.p_masked_hint,
				last_validated_at: null,
				validation_status: "unknown",
				last_error_code: null,
				last_error_message: null,
				last_validated_details: null,
				rotated_at: "2026-11-18 12:00:00+00",
			});
			return { data: null, error: null };
		case "sb_tenant_secret_read": {
			db.reads.push({ ...args });
			const row = db.envelopes.get(key);
			return {
				data: row
					? {
							kms_key_arn: row.p_kms_key_arn,
							encrypted_data_key: row.p_encrypted_data_key,
							iv: row.p_iv,
							ciphertext: row.p_ciphertext,
							auth_tag: row.p_auth_tag,
							context_version: row.p_context_version,
						}
					: null,
				error: null,
			};
		}
		case "sb_tenant_secret_list_bindings":
			return {
				data: [...db.bindings.entries()]
					.filter(([k]) => k.startsWith(`${args.p_workspace_id}/`))
					.map(([, row]) => row),
				error: null,
			};
		case "sb_tenant_secret_update_validation": {
			const row = db.bindings.get(key);
			if (row) {
				row.validation_status = args.p_validation_status;
				row.last_error_code = args.p_last_error_code;
				row.last_validated_details = args.p_last_validated_details
					? JSON.stringify(args.p_last_validated_details)
					: null;
			}
			return { data: null, error: null };
		}
		case "sb_tenant_secret_resolve_verify_token": {
			for (const row of db.envelopes.values()) {
				if (
					row.p_secret_kind === "meta-verify-token" &&
					row.p_lookup_sha256 === args.p_lookup_sha256
				) {
					return { data: row.p_workspace_id, error: null };
				}
			}
			return { data: null, error: null };
		}
		default:
			return { data: "vault-path-value", error: null };
	}
};

let kms: FakeTenantSecretsKms;

beforeEach(() => {
	pinClaims.clear();
	db.envelopes.clear();
	db.bindings.clear();
	db.reads.length = 0;
	rpcMock.mockReset();
	rpcMock.mockImplementation(fakeRpc);
	createAdminClientMock.mockClear();
	PoolMock.mockClear();
	_resetVaultSecretCache();
	_setVaultSecretCacheTtls(60_000, 5_000);
	_setVaultSecretCacheClock(() => 0);
	kms = createFakeTenantSecretsKms();
	_setKmsTenantSecretStoreForTests(
		createKmsTenantSecretStore({ kms: () => kms }),
	);
	vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
	vi.stubEnv("SUPABASE_SECRET_KEY", "test-service-role-key");
	vi.stubEnv("SUPABASE_DB_URL", "");
	vi.stubEnv("SELF_HOSTED", "");
	vi.stubEnv("VERCEL", "");
	vi.stubEnv("DB_BACKEND", "");
	vi.stubEnv("VAULT_BACKEND", "kms");
});

afterEach(() => {
	_setKmsTenantSecretStoreForTests(undefined);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

const store = (secret = SECRET, workspaceId = WS_A) =>
	storeWorkspaceSecret({ workspaceId, kind: "meta-access-token", secret });
const read = (input: { workspaceId?: string; allowMissing?: boolean } = {}) =>
	readWorkspaceSecret({
		workspaceId: input.workspaceId ?? WS_A,
		kind: "meta-access-token",
		allowMissing: input.allowMissing,
	});

describe("VAULT_BACKEND unset (flag off)", () => {
	it("keeps the Vault RPC path: same RPC and args, no KMS call", async () => {
		vi.stubEnv("VAULT_BACKEND", "");
		await expect(read()).resolves.toBe("vault-path-value");
		expect(rpcMock.mock.calls).toEqual([
			[
				"sb_read_workspace_secret",
				{ p_workspace_id: WS_A, p_secret_kind: "meta-access-token" },
			],
		]);
		expect(kms.calls).toEqual({ generateDataKey: 0, decrypt: 0 });
	});
});

describe("VAULT_BACKEND=kms", () => {
	it("stores an envelope (never the plaintext) and reads it back", async () => {
		await store();
		const [[, args]] = rpcCalls("sb_tenant_secret_upsert");
		expect(JSON.stringify(args)).not.toContain(SECRET);
		expect(args).toMatchObject({
			p_workspace_id: WS_A,
			p_secret_kind: "meta-access-token",
			p_kms_key_arn: kms.keyArn,
			p_context_version: 1,
			p_lookup_sha256: null,
			p_masked_hint: "••••0001",
			p_actor_user_id: null,
		});
		await expect(read()).resolves.toBe(SECRET);
		expect(kms.calls).toEqual({ generateDataKey: 1, decrypt: 1 });
		expect(PoolMock).not.toHaveBeenCalled();
	});

	it("serves cache hits with 0 KMS calls and 0 RPCs", async () => {
		await store();
		await read();
		const rpcsBefore = rpcMock.mock.calls.length;
		for (let i = 0; i < 5; i++) await expect(read()).resolves.toBe(SECRET);
		expect(kms.calls.decrypt).toBe(1);
		expect(rpcMock.mock.calls.length).toBe(rpcsBefore);
	});

	it("writes one audit read per store read (cache miss), labelled by runtime", async () => {
		let now = 0;
		_setVaultSecretCacheClock(() => now);
		await store();
		await read();
		await read();
		now += 61_000;
		await read();
		expect(db.reads).toEqual([
			{
				p_workspace_id: WS_A,
				p_secret_kind: "meta-access-token",
				p_reader: "worker",
			},
			{
				p_workspace_id: WS_A,
				p_secret_kind: "meta-access-token",
				p_reader: "worker",
			},
		]);
		expect(kms.calls.decrypt).toBe(2);
	});

	it("singleflight: 20 concurrent cold reads make 1 RPC and 1 Decrypt", async () => {
		await store();
		const values = await Promise.all(Array.from({ length: 20 }, () => read()));
		expect(new Set(values)).toEqual(new Set([SECRET]));
		expect(rpcCalls("sb_tenant_secret_read")).toHaveLength(1);
		expect(kms.calls.decrypt).toBe(1);
	});

	it("store invalidates the cached value", async () => {
		await store();
		await expect(read()).resolves.toBe(SECRET);
		await store("synthetic-meta-token-0002");
		await expect(read()).resolves.toBe("synthetic-meta-token-0002");
	});

	it("missing: throws vault_secret_missing; allowMissing returns undefined (negative cache)", async () => {
		await expect(read()).rejects.toThrow(/^vault_secret_missing/);
		await expect(read({ allowMissing: true })).resolves.toBeUndefined();
		await expect(read({ allowMissing: true })).resolves.toBeUndefined();
		expect(rpcCalls("sb_tenant_secret_read")).toHaveLength(2);
	});

	it("an envelope replayed into another workspace fails closed, even with allowMissing", async () => {
		await store();
		const stolen = db.envelopes.get(`${WS_A}/meta-access-token`) as Row;
		db.envelopes.set(`${WS_B}/meta-access-token`, {
			...stolen,
			p_workspace_id: WS_B,
		});
		await expect(
			read({ workspaceId: WS_B, allowMissing: true }),
		).rejects.toThrow(/^vault_/);
		// errors are never cached
		await expect(
			read({ workspaceId: WS_B, allowMissing: true }),
		).rejects.toThrow(/^vault_/);
		expect(rpcCalls("sb_tenant_secret_read")).toHaveLength(2);
	});

	it("an RPC error surfaces as vault_rpc_error and is not cached", async () => {
		rpcMock.mockResolvedValueOnce({
			data: null,
			error: { message: "upstream timeout" },
		});
		await expect(read({ allowMissing: true })).rejects.toThrow(
			"vault_rpc_error: upstream timeout",
		);
		await expect(read({ allowMissing: true })).resolves.toBeUndefined();
	});

	it("rejects an empty secret before any KMS or RPC call", async () => {
		await expect(store("   ")).rejects.toThrow("secret_value_required");
		expect(kms.calls.generateDataKey).toBe(0);
		expect(rpcMock).not.toHaveBeenCalled();
	});

	it("lists bindings and updates validation through RPCs, without SUPABASE_DB_URL", async () => {
		await store();
		await updateWorkspaceSecretValidation({
			workspaceId: WS_A,
			kind: "meta-access-token",
			validationStatus: "valid",
			validationDetails: { response_code: 200 },
		});
		const bindings = await listWorkspaceSecretBindings(WS_A);
		expect(bindings).toEqual([
			{
				kind: "meta-access-token",
				maskedHint: "••••0001",
				lastValidatedAt: undefined,
				validationStatus: "valid",
				lastErrorCode: undefined,
				errorMessage: undefined,
				validationDetails: { response_code: 200 },
				rotatedAt: "2026-11-18 12:00:00+00",
			},
		]);
		expect(PoolMock).not.toHaveBeenCalled();
	});

	it("resolves the verify token by SHA-256 lookup hash; the token itself never leaves", async () => {
		const token = "synthetic-verify-token-01";
		await storeWorkspaceSecret({
			workspaceId: WS_A,
			kind: "meta-verify-token",
			secret: token,
		});
		const expectedHash = createHash("sha256").update(token).digest("base64");
		expect(rpcCalls("sb_tenant_secret_upsert")[0]?.[1]).toMatchObject({
			p_lookup_sha256: expectedHash,
		});
		await expect(resolveWorkspaceByVerifyToken(token)).resolves.toBe(WS_A);
		await expect(
			resolveWorkspaceByVerifyToken("synthetic-other-token"),
		).resolves.toBeUndefined();
		const resolveArgs = rpcCalls("sb_tenant_secret_resolve_verify_token");
		expect(JSON.stringify(resolveArgs)).not.toContain(token);
		expect(kms.calls.decrypt).toBe(0);
	});

	it("never logs a secret or puts it in an error message", async () => {
		const spies = (["log", "info", "warn", "error", "debug"] as const).map(
			(level) => vi.spyOn(console, level).mockImplementation(() => {}),
		);
		await store();
		await read();
		invalidateWorkspaceSecret(WS_A, "meta-access-token");
		const row = db.envelopes.get(`${WS_A}/meta-access-token`) as Row;
		row.p_auth_tag = Buffer.alloc(16).toString("base64");
		const error = (await read().then(
			() => undefined,
			(caught: unknown) => caught,
		)) as Error;
		expect(error.message).toMatch(/^vault_envelope_decrypt_failed/);
		expect(error.message).not.toContain(SECRET);
		expect(String(error.stack)).not.toContain(SECRET);
		for (const spy of spies) {
			expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
		}
	});
});

describe("misconfiguration fails closed", () => {
	it("an unknown VAULT_BACKEND throws on every vault operation", async () => {
		vi.stubEnv("VAULT_BACKEND", "aws-kms");
		await expect(read({ allowMissing: true })).rejects.toThrow(
			/^vault_backend_invalid/,
		);
		await expect(store()).rejects.toThrow(/^vault_backend_invalid/);
		await expect(listWorkspaceSecretBindings(WS_A)).rejects.toThrow(
			/^vault_backend_invalid/,
		);
		await expect(
			updateWorkspaceSecretValidation({
				workspaceId: WS_A,
				kind: "meta-access-token",
				validationStatus: "valid",
			}),
		).rejects.toThrow(/^vault_backend_invalid/);
		await expect(resolveWorkspaceByVerifyToken("x")).rejects.toThrow(
			/^vault_backend_invalid/,
		);
		expect(rpcMock).not.toHaveBeenCalled();
	});

	it("DB_BACKEND=bridge without VAULT_BACKEND=kms throws vault_backend_requires_kms", async () => {
		vi.stubEnv("VAULT_BACKEND", "");
		vi.stubEnv("DB_BACKEND", "bridge");
		await expect(read({ allowMissing: true })).rejects.toThrow(
			/^vault_backend_requires_kms/,
		);
		await expect(store()).rejects.toThrow(/^vault_backend_requires_kms/);
		expect(rpcMock).not.toHaveBeenCalled();
		expect(PoolMock).not.toHaveBeenCalled();
	});

	it("DB_BACKEND=bridge with VAULT_BACKEND=kms works without pg", async () => {
		vi.stubEnv("DB_BACKEND", "bridge");
		await store();
		await expect(read()).resolves.toBe(SECRET);
		expect(PoolMock).not.toHaveBeenCalled();
	});

	it("a malformed KMS key id fails the read even with allowMissing", async () => {
		vi.stubEnv("TENANT_SECRETS_KMS_KEY_ID", "not-a-key");
		await expect(read({ allowMissing: true })).rejects.toThrow(
			/^vault_kms_config_error/,
		);
		await expect(store()).rejects.toThrow(/^vault_kms_config_error/);
		expect(kms.calls).toEqual({ generateDataKey: 0, decrypt: 0 });
	});
});

// ── BORD-1133: resolveOrCreateWorkspacePhonePin (kms backend) ─────────────────

describe("resolveOrCreateWorkspacePhonePin (VAULT_BACKEND=kms)", () => {
	it("creates, stores and re-reads the workspace PIN through the envelope store", async () => {
		const created = await resolveOrCreateWorkspacePhonePin({
			workspaceId: WS_A,
			actorUserId: "0b0f6f3e-2000-4000-8000-000000000002",
		});

		expect(created.created).toBe(true);
		expect(created.pin).toMatch(/^\d{6}$/);
		const [[, upsert]] = rpcCalls("sb_tenant_secret_upsert");
		expect(upsert).toMatchObject({
			p_workspace_id: WS_A,
			p_secret_kind: "meta-phone-pin",
			p_masked_hint: "••••",
		});
		expect(JSON.stringify(upsert)).not.toContain(created.pin);

		// Second call: the PIN exists → returned with no new write.
		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS_A }),
		).resolves.toEqual({ pin: created.pin, created: false });
		expect(rpcCalls("sb_tenant_secret_upsert")).toHaveLength(1);
		expect(PoolMock).not.toHaveBeenCalled();
	});

	it("blocks a concurrent initializer until the first PIN is visible", async () => {
		let release = () => {};
		let entered = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const inUpsert = new Promise<void>((resolve) => {
			entered = resolve;
		});
		rpcMock.mockImplementation(async (fn: string, args: Row) => {
			if (fn === "sb_tenant_secret_upsert") {
				entered();
				await gate;
			}
			return fakeRpc(fn, args);
		});
		const first = resolveOrCreateWorkspacePhonePin({ workspaceId: WS_A });
		await inUpsert;
		try {
			await expect(
				resolveOrCreateWorkspacePhonePin({ workspaceId: WS_A }),
			).rejects.toThrow("meta_phone_pin_unavailable");
		} finally {
			release();
		}
		const created = await first;
		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS_A }),
		).resolves.toEqual({ pin: created.pin, created: false });
		expect(rpcCalls("sb_tenant_secret_upsert")).toHaveLength(1);
	});

	it("keeps PINs workspace-scoped", async () => {
		const a = await resolveOrCreateWorkspacePhonePin({ workspaceId: WS_A });
		const b = await resolveOrCreateWorkspacePhonePin({ workspaceId: WS_B });
		expect(rpcCalls("sb_tenant_secret_upsert")).toHaveLength(2);
		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS_A }),
		).resolves.toEqual({ pin: a.pin, created: false });
		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS_B }),
		).resolves.toEqual({ pin: b.pin, created: false });
	});
});
