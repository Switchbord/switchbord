import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createFakeTenantSecretsKms } from "./fake-kms";
import { createKmsTenantSecretStore } from "./kms-store";

const address = {
	workspaceId: "0f6c2a8e-3a52-4c1e-9d7b-0a1b2c3d4e5f",
	kind: "meta-verify-token",
} as const;
const input = { ...address, secret: " synthetic fixture ", maskedHint: "hint" };

// One synthetic row. Capture the read result when the audited RPC executes,
// independently of when the caller receives its reply.
const fixture = () => {
	let row: Record<string, unknown> | null = null;
	const reply = (fn: string, args: Record<string, unknown>) => {
		if (fn === "sb_tenant_secret_upsert") {
			row = {
				kms_key_arn: args.p_kms_key_arn,
				encrypted_data_key: args.p_encrypted_data_key,
				iv: args.p_iv,
				ciphertext: args.p_ciphertext,
				auth_tag: args.p_auth_tag,
				context_version: args.p_context_version,
			};
			return { data: null, error: null };
		}
		if (fn === "sb_tenant_secret_read") return { data: row, error: null };
		throw new Error("unexpected RPC");
	};
	const rpc = vi.fn(
		async (
			fn: string,
			args: Record<string, unknown>,
		): Promise<{
			data: unknown;
			error: { message: string } | null;
		}> => reply(fn, args),
	);
	const kms = createFakeTenantSecretsKms();
	const store = createKmsTenantSecretStore({
		kms: () => kms,
		client: () => ({ rpc }),
		env: () => ({ TENANT_SECRETS_READER: "script" }),
	});
	const holdNextReply = () => {
		let entered!: () => void;
		let release!: () => void;
		const captured = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		rpc.mockImplementationOnce(async (fn, args) => {
			const result = reply(fn, args);
			entered();
			await released;
			return result;
		});
		return { captured, release };
	};
	return { rpc, store, kms, holdNextReply, reply };
};

describe("KMS envelope revisions", () => {
	it("returns only a domain-separated digest of the written envelope, fresh even for identical replacements", async () => {
		const { rpc, store, kms } = fixture();
		const first = await store.storeWithRevision(input);
		const second = await store.storeWithRevision(input);
		expect(first).not.toBe(second);
		expect(kms.calls).toEqual({ generateDataKey: 2, decrypt: 0 });
		expect(rpc.mock.calls.map(([fn]) => fn)).toEqual([
			"sb_tenant_secret_upsert",
			"sb_tenant_secret_upsert",
		]);
		// Pin the encoding across releases: callers can retain the digest, never
		// a plaintext-derived verifier, key material or any raw envelope fields.
		const args = rpc.mock.calls[1]?.[1];
		if (!args) throw new Error("missing replacement upsert");
		const digest = createHash("sha256").update(
			"sb12-tenant-secret-revision:v1\0",
		);
		for (const field of ["p_encrypted_data_key", "p_iv", "p_auth_tag"]) {
			digest.update(Buffer.from(String(args[field]), "base64"));
		}
		expect(second).toBe(digest.digest("hex"));
		await expect(store.readWithRevision(address)).resolves.toEqual({
			secret: input.secret.trim(),
			revision: second,
		});
	});

	it("pairs a pending write and audited read with their own envelope when both replies arrive after a replacement", async () => {
		const { store, rpc, holdNextReply, kms } = fixture();
		const write = holdNextReply();
		const firstWrite = store.storeWithRevision(input);
		await write.captured;
		const read = holdNextReply();
		const firstRead = store.readWithRevision(address);
		await read.captured;
		const replacement = { ...input, secret: "replacement" };
		const second = await store.storeWithRevision(replacement);
		write.release();
		read.release();
		const first = await firstWrite;
		expect(first).not.toBe(second);
		await expect(firstRead).resolves.toEqual({
			secret: input.secret.trim(),
			revision: first,
		});
		await expect(store.readWithRevision(address)).resolves.toEqual({
			secret: replacement.secret,
			revision: second,
		});
		const reads = rpc.mock.calls.filter(
			([fn]) => fn === "sb_tenant_secret_read",
		);
		expect(reads.map(([, args]) => args)).toEqual(
			Array(2).fill({
				p_workspace_id: address.workspaceId,
				p_secret_kind: address.kind,
				p_reader: "script",
			}),
		);
		expect(kms.calls.decrypt).toBe(2);
	});

	it("preserves legacy results and returns no pair for a missing or blank secret", async () => {
		const { store } = fixture();
		await expect(store.readWithRevision(address)).resolves.toBeUndefined();
		await expect(store.store(input)).resolves.toBeUndefined();
		await expect(store.read(address)).resolves.toBe(input.secret.trim());
		await store.store({ ...input, secret: " \t" });
		await expect(store.readWithRevision(address)).resolves.toBeUndefined();
		await expect(store.read(address)).resolves.toBeUndefined();
	});

	it("rejects a failed upsert, failed audited read, or unauthenticated envelope", async () => {
		const { store, rpc, kms, reply } = fixture();
		const rpcError = { data: null, error: { message: "synthetic failure" } };
		rpc.mockResolvedValueOnce(rpcError);
		await expect(store.storeWithRevision(input)).rejects.toThrow(
			"vault_rpc_error",
		);
		await store.store(input);
		rpc.mockResolvedValueOnce(rpcError);
		await expect(store.readWithRevision(address)).rejects.toThrow(
			"vault_rpc_error",
		);
		// Keep key, IV and tag intact (and hence the candidate revision) but
		// flip a ciphertext bit. No revision may escape before GCM succeeds.
		rpc.mockImplementationOnce(async (fn, args) => {
			const { data } = reply(fn, args);
			const ciphertext = Buffer.from(String(data?.ciphertext), "base64");
			ciphertext.writeUInt8(ciphertext.readUInt8() ^ 1);
			return {
				data: { ...data, ciphertext: ciphertext.toString("base64") },
				error: null,
			};
		});
		await expect(store.readWithRevision(address)).rejects.toThrow(
			"vault_envelope_decrypt_failed",
		);
		expect(kms.calls.decrypt).toBe(1);
	});
});
