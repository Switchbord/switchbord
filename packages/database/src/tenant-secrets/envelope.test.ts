import { describe, expect, it } from "vitest";
import {
	buildEncryptionContext,
	canonicalAad,
	ENVELOPE_CONTEXT_VERSION,
	openTenantSecret,
	sealTenantSecret,
	verifyTokenLookupHash,
} from "./envelope";
import { createFakeTenantSecretsKms, FAKE_KMS_KEY_ALIAS } from "./fake-kms";

// BORD-1113 (C4): KMS envelope = GenerateDataKey(AES_256) + local AES-256-GCM,
// AAD = canonical encryption context. Synthetic values only.
const WS_A = "0f6c2a8e-3a52-4c1e-9d7b-0a1b2c3d4e5f";
const WS_B = "7d1e9b40-5c63-4f8a-8e2d-1f2e3d4c5b6a";
const SECRET = "synthetic-token-value-0001";

const seal = async (
	kms = createFakeTenantSecretsKms(),
	workspaceId = WS_A,
	plaintext = SECRET,
) => ({
	kms,
	envelope: await sealTenantSecret({
		kms,
		keyId: FAKE_KMS_KEY_ALIAS,
		workspaceId,
		kind: "meta-access-token",
		plaintext,
	}),
});

const flipFirstByte = (buffer: Buffer): Buffer => {
	const copy = Buffer.from(buffer);
	copy[0] ^= 0x01;
	return copy;
};

describe("tenant secret envelope (AES-256-GCM under a KMS data key)", () => {
	it("round-trips and records the key ARN, 12-byte IV, 16-byte tag and context version", async () => {
		const { kms, envelope } = await seal();
		expect(envelope.iv).toHaveLength(12);
		expect(envelope.authTag).toHaveLength(16);
		expect(envelope.contextVersion).toBe(ENVELOPE_CONTEXT_VERSION);
		expect(envelope.kmsKeyArn).toBe(kms.keyArn);
		expect(envelope.ciphertext.toString("utf8")).not.toContain(SECRET);
		const plaintext = await openTenantSecret({
			kms,
			keyId: FAKE_KMS_KEY_ALIAS,
			workspaceId: WS_A,
			kind: "meta-access-token",
			envelope,
		});
		expect(plaintext).toBe(SECRET);
		expect(kms.calls).toEqual({ generateDataKey: 1, decrypt: 1 });
	});

	it("uses GenerateDataKey with the purpose/workspace/kind context and Decrypt with KeyId", async () => {
		const { kms, envelope } = await seal();
		await openTenantSecret({
			kms,
			keyId: FAKE_KMS_KEY_ALIAS,
			workspaceId: WS_A,
			kind: "meta-access-token",
			envelope,
		});
		const expected = {
			purpose: "sb12-tenant-secret",
			workspace_id: WS_A,
			secret_kind: "meta-access-token",
		};
		expect(kms.requests[0]).toEqual({
			op: "GenerateDataKey",
			keyId: FAKE_KMS_KEY_ALIAS,
			encryptionContext: expected,
		});
		expect(kms.requests[1]).toEqual({
			op: "Decrypt",
			keyId: FAKE_KMS_KEY_ALIAS,
			encryptionContext: expected,
		});
	});

	it("draws a fresh IV and data key for every seal", async () => {
		const kms = createFakeTenantSecretsKms();
		const a = (await seal(kms)).envelope;
		const b = (await seal(kms)).envelope;
		expect(a.iv.equals(b.iv)).toBe(false);
		expect(a.encryptedDataKey.equals(b.encryptedDataKey)).toBe(false);
		expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
	});

	it("zeroes every plaintext data key after use (seal and open)", async () => {
		const { kms, envelope } = await seal();
		await openTenantSecret({
			kms,
			keyId: FAKE_KMS_KEY_ALIAS,
			workspaceId: WS_A,
			kind: "meta-access-token",
			envelope,
		});
		expect(kms.issuedPlaintextKeys).toHaveLength(2);
		for (const key of kms.issuedPlaintextKeys) {
			expect(key.every((byte) => byte === 0)).toBe(true);
		}
	});

	it.each([
		["iv", { iv: true }],
		["auth tag", { authTag: true }],
		["ciphertext", { ciphertext: true }],
		["encrypted data key", { encryptedDataKey: true }],
	] as const)("fails closed when the %s is tampered with", async (_label, flip) => {
		const { kms, envelope } = await seal();
		const tampered = {
			...envelope,
			iv: "iv" in flip ? flipFirstByte(envelope.iv) : envelope.iv,
			authTag:
				"authTag" in flip ? flipFirstByte(envelope.authTag) : envelope.authTag,
			ciphertext:
				"ciphertext" in flip
					? flipFirstByte(envelope.ciphertext)
					: envelope.ciphertext,
			encryptedDataKey:
				"encryptedDataKey" in flip
					? flipFirstByte(envelope.encryptedDataKey)
					: envelope.encryptedDataKey,
		};
		const error = await openTenantSecret({
			kms,
			keyId: FAKE_KMS_KEY_ALIAS,
			workspaceId: WS_A,
			kind: "meta-access-token",
			envelope: tampered,
		}).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/^vault_/);
		expect((error as Error).message).not.toContain(SECRET);
	});

	it("fails closed when an envelope is replayed under another workspace or kind", async () => {
		const { kms, envelope } = await seal();
		for (const target of [
			{ workspaceId: WS_B, kind: "meta-access-token" as const },
			{ workspaceId: WS_A, kind: "openai-api-key" as const },
		]) {
			await expect(
				openTenantSecret({
					kms,
					keyId: FAKE_KMS_KEY_ALIAS,
					...target,
					envelope,
				}),
			).rejects.toThrow(/^vault_/);
		}
	});

	it("binds the AAD too: a data key re-wrapped for another workspace cannot open the ciphertext", async () => {
		// Simulates a KMS that ignored the context: the attacker re-wraps the
		// same data key for workspace B and swaps the encrypted data key.
		const kms = createFakeTenantSecretsKms();
		const { envelope } = await seal(kms);
		const rewrapped = kms.rewrapForTest(envelope.encryptedDataKey, {
			from: buildEncryptionContext(WS_A, "meta-access-token"),
			to: buildEncryptionContext(WS_B, "meta-access-token"),
		});
		await expect(
			openTenantSecret({
				kms,
				keyId: FAKE_KMS_KEY_ALIAS,
				workspaceId: WS_B,
				kind: "meta-access-token",
				envelope: { ...envelope, encryptedDataKey: rewrapped },
			}),
		).rejects.toThrow(/^vault_envelope_decrypt_failed/);
	});

	it("rejects an unknown context version or malformed lengths before calling KMS", async () => {
		const { kms, envelope } = await seal();
		const decryptsBefore = kms.calls.decrypt;
		for (const bad of [
			{ ...envelope, contextVersion: 2 },
			{ ...envelope, iv: envelope.iv.subarray(0, 11) },
			{ ...envelope, authTag: envelope.authTag.subarray(0, 8) },
		]) {
			await expect(
				openTenantSecret({
					kms,
					keyId: FAKE_KMS_KEY_ALIAS,
					workspaceId: WS_A,
					kind: "meta-access-token",
					envelope: bad,
				}),
			).rejects.toThrow(/^vault_envelope_invalid/);
		}
		expect(kms.calls.decrypt).toBe(decryptsBefore);
	});

	it("serialises the context canonically (sorted keys) and lower-cases the workspace id", () => {
		const context = buildEncryptionContext(WS_A.toUpperCase(), "groq-api-key");
		expect(context).toEqual({
			purpose: "sb12-tenant-secret",
			workspace_id: WS_A,
			secret_kind: "groq-api-key",
		});
		expect(canonicalAad(context).toString("utf8")).toBe(
			`{"purpose":"sb12-tenant-secret","secret_kind":"groq-api-key","workspace_id":"${WS_A}"}`,
		);
		expect(() => buildEncryptionContext("not-a-uuid", "groq-api-key")).toThrow(
			/^vault_invalid_workspace_id/,
		);
	});

	it("hashes verify tokens with SHA-256 (32 bytes, exact match semantics)", () => {
		expect(verifyTokenLookupHash("abc").toString("hex")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
		expect(
			verifyTokenLookupHash(" abc").equals(verifyTokenLookupHash("abc")),
		).toBe(false);
	});
});
