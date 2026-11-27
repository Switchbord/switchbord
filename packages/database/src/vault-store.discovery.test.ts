import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { query, tx, release, rpc, kms } = vi.hoisted(() => ({
	query: vi.fn(),
	tx: vi.fn<(...args: [string, unknown[]?]) => Promise<unknown>>(),
	release: vi.fn(),
	rpc: vi.fn(),
	kms: { readWithRevision: vi.fn(), storeWithRevision: vi.fn() },
}));
vi.mock("pg", () => ({
	Pool: class {
		query = query;
		connect = async () => ({ query: tx, release });
	},
}));
vi.mock("./admin-client", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("./tenant-secrets", async (importOriginal) => ({
	...(await importOriginal<typeof import("./tenant-secrets")>()),
	getKmsTenantSecretStore: () => kms,
}));

import {
	_getVaultSecretCacheSize,
	_resetVaultSecretCache,
	readDiscoverySecretWithRevision,
	readWorkspaceSecret,
	storeDiscoveryTokenWithRevision,
	storeWorkspaceSecret,
} from "./vault-store";

const workspaceId = randomUUID();
const actorUserId = randomUUID();
const token = "meta-access-token";
const signer = "webhook-signing-secret";
const secret = randomUUID();
const input = { workspaceId, actorUserId, secret };
const revision = "a".repeat(64);

beforeEach(() => {
	vi.resetAllMocks();
	_resetVaultSecretCache();
	vi.stubEnv("SUPABASE_DB_URL", "postgres://unused.invalid/synthetic");
	vi.stubEnv("SUPABASE_SECRET_KEY", "fixture");
	vi.stubEnv("VAULT_BACKEND", "supabase");
	rpc.mockResolvedValue({ data: "rpc-only", error: null });
});
afterEach(() => vi.unstubAllEnvs());

it.each([
	token,
	signer,
] as const)("reads %s and its fingerprint from one scoped Vault snapshot", async (kind) => {
	await readWorkspaceSecret({ workspaceId, kind }); // seed an unrelated cached value
	vi.stubEnv("SUPABASE_SECRET_KEY", ""); // direct SQL needs no RPC credentials
	query.mockResolvedValue({ rows: [{ secret, revision }] });
	await expect(
		readDiscoverySecretWithRevision(workspaceId, kind),
	).resolves.toEqual({ secret, revision });
	expect(query).toHaveBeenCalledTimes(1);
	const [[sql, params]] = query.mock.calls;
	expect(params).toEqual([workspaceId, kind]);
	expect(sql).toMatch(
		/left join vault\.decrypted_secrets\s+\w+\s+on\s+\w+\.id\s*=\s*\w+\.vault_secret_id/i,
	);
	expect(sql).toMatch(
		/workspace_id\s*=\s*\$1\s+and\s+\w+\.secret_kind\s*=\s*\$2/i,
	);
	expect(sql).toMatch(/\.decrypted_secret\s+as secret/i);
	expect(sql).toMatch(/sha256\(/i);
	expect(sql).toMatch(/\.secret\b/);
	expect(sql).toMatch(/\.description\b/);
	expect(sql).toMatch(/extract\(epoch from \w+\.updated_at\)/i);
	expect(rpc).toHaveBeenCalledTimes(1);
});

it("distinguishes no binding from a dangling binding or failed SQL, without downgrading to RPC", async () => {
	vi.stubEnv("SELF_HOSTED", "true");
	query
		.mockResolvedValueOnce({ rows: [] })
		.mockResolvedValueOnce({ rows: [{ secret: null, revision }] })
		.mockRejectedValueOnce(new Error("private driver detail"));
	const read = () => readDiscoverySecretWithRevision(workspaceId, token);
	await expect(read()).resolves.toBeUndefined();
	await expect(read()).rejects.toThrow(/^vault_read_error$/);
	await expect(read()).rejects.toThrow(/^vault_read_error$/);
	expect(rpc).not.toHaveBeenCalled();
});

it("keeps RPC-only discovery bearer-only and does not resolve a signer", async () => {
	vi.stubEnv("SUPABASE_DB_URL", "");
	await expect(
		readDiscoverySecretWithRevision(workspaceId, token),
	).resolves.toEqual({ secret: "rpc-only" });
	await expect(
		readDiscoverySecretWithRevision(workspaceId, signer),
	).resolves.toBeUndefined();
	expect(rpc.mock.calls).toEqual([
		[
			"sb_read_workspace_secret",
			{ p_workspace_id: workspaceId, p_secret_kind: token },
		],
	]);
	vi.stubEnv("SUPABASE_SECRET_KEY", "");
	vi.stubEnv("SELF_HOSTED", "true");
	vi.stubEnv("WHATSAPP_META_ACCESS_TOKEN", "not-stored");
	await expect(
		readDiscoverySecretWithRevision(workspaceId, token),
	).resolves.toBeUndefined();
	expect(query).not.toHaveBeenCalled();
});

// Fake only the driver's result sets. Distinguish the transaction connection
// from pool.query: a later lookup could return a concurrent writer's receipt.
function writes(existing: boolean, failCommit = false) {
	const id = randomUUID();
	tx.mockImplementation(async (sql) => {
		if (sql.includes("for update"))
			return existing
				? { rowCount: 1, rows: [{ vault_secret_id: id }] }
				: { rowCount: 0, rows: [] };
		if (sql.includes("vault.create_secret"))
			return { rows: [{ create_secret: id }] };
		if (sql.includes("as revision")) return { rows: [{ revision }] };
		if (failCommit && sql === "commit")
			throw new Error("private driver detail");
		return { rows: [] };
	});
	return id;
}

it.each([
	false,
	true,
])("returns only this transaction's committed receipt (existing=%s)", async (existing) => {
	const id = writes(existing);
	await readWorkspaceSecret({ workspaceId, kind: token });
	await expect(storeDiscoveryTokenWithRevision(input)).resolves.toBe(revision);
	const statements = tx.mock.calls.map(([sql]) => sql.trim());
	const receipt = statements.findIndex((sql) => sql.includes("as revision"));
	const write = statements.findIndex((sql) =>
		/vault\.(create|update)_secret/.test(sql),
	);
	expect(write).toBeGreaterThan(-1);
	expect(receipt).toBeGreaterThan(write);
	expect(tx.mock.calls[receipt]?.[1]).toContain(id);
	expect(statements.slice(receipt + 1)).toEqual(["commit"]);
	expect(query).not.toHaveBeenCalled();
	expect(_getVaultSecretCacheSize()).toBe(0);
});

it("does not issue a receipt or invalidate the cache on a failed commit", async () => {
	writes(true, true);
	await readWorkspaceSecret({ workspaceId, kind: token });
	await expect(storeDiscoveryTokenWithRevision(input)).rejects.toThrow(
		/^vault_write_error$/,
	);
	expect(tx).toHaveBeenLastCalledWith("rollback");
	expect(release).toHaveBeenCalledTimes(1);
	expect(_getVaultSecretCacheSize()).toBe(1);
});

it.each([
	false,
	true,
])("versions every paired token and signer write; ordinary token writes displace the paired description (existing=%s)", async (existing) => {
	writes(existing);
	const write = (kind: typeof token | typeof signer) =>
		storeWorkspaceSecret({ ...input, kind });
	await storeDiscoveryTokenWithRevision(input);
	await storeDiscoveryTokenWithRevision(input);
	await expect(write(token)).resolves.toBeUndefined();
	await expect(write(signer)).resolves.toBeUndefined();
	await expect(write(signer)).resolves.toBeUndefined();
	const descriptions = tx.mock.calls
		.filter(([sql]) => /vault\.(create|update)_secret/.test(sql))
		.map(([, values]) => String(values?.at(-1)));
	expect(descriptions).toHaveLength(5);
	const uuid =
		/\b[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\b/i;
	const markers = descriptions.map(
		(description) => description.replace(workspaceId, "").match(uuid)?.[0],
	);
	expect(markers.every(Boolean)).toBe(true);
	expect(new Set(markers).size).toBe(descriptions.length);
});

it("delegates KMS reads/writes and invalidates the ordinary cache after the KMS commit", async () => {
	await readWorkspaceSecret({ workspaceId, kind: token });
	vi.stubEnv("VAULT_BACKEND", "kms");
	kms.storeWithRevision.mockResolvedValue(revision);
	kms.readWithRevision.mockResolvedValue({ secret, revision });
	await expect(
		storeDiscoveryTokenWithRevision({ ...input, secret: ` ${secret} ` }),
	).resolves.toBe(revision);
	expect(kms.storeWithRevision).toHaveBeenCalledWith({
		...input,
		kind: token,
		maskedHint: `••••${secret.slice(-4)}`,
	});
	expect(_getVaultSecretCacheSize()).toBe(0);
	await expect(
		readDiscoverySecretWithRevision(workspaceId, signer),
	).resolves.toEqual({ secret, revision });
	expect(kms.readWithRevision).toHaveBeenCalledWith({
		workspaceId,
		kind: signer,
	});
	expect(query).not.toHaveBeenCalled();
	expect(tx).not.toHaveBeenCalled();
});
