/**
 * BORD-1113 (A8, C4): KMS envelope encryption for tenant secrets.
 *
 * Write: KMS GenerateDataKey (AES_256) under the encryption context
 * { purpose, workspace_id, secret_kind } -> AES-256-GCM with a random 12-byte
 * IV and AAD = the canonical context -> store the encrypted data key, IV,
 * ciphertext and 16-byte tag. Read: KMS Decrypt (KeyId + the same context)
 * -> AES-256-GCM open. A swapped workspace/kind fails twice: KMS refuses the
 * context and the GCM tag does not verify. Plaintext data keys are zeroed
 * after use. Errors start with `vault_` and never carry secret material.
 */
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from "node:crypto";

export const ENCRYPTION_PURPOSE = "sb12-tenant-secret";
/** Version of the context/AAD scheme stored in tenant_secret_envelopes.context_version. */
export const ENVELOPE_CONTEXT_VERSION = 1;
export const ENVELOPE_IV_BYTES = 12;
export const ENVELOPE_TAG_BYTES = 16;
const DATA_KEY_BYTES = 32;

export type EncryptionContext = {
	readonly purpose: typeof ENCRYPTION_PURPOSE;
	readonly workspace_id: string;
	readonly secret_kind: string;
};

/** The only KMS operations the backend uses (GenerateDataKey + Decrypt). */
export type TenantSecretsKms = {
	generateDataKey(input: {
		readonly keyId: string;
		readonly encryptionContext: EncryptionContext;
	}): Promise<{
		readonly plaintext: Uint8Array;
		readonly ciphertextBlob: Uint8Array;
		readonly keyId: string;
	}>;
	decrypt(input: {
		readonly keyId: string;
		readonly ciphertextBlob: Uint8Array;
		readonly encryptionContext: EncryptionContext;
	}): Promise<{ readonly plaintext: Uint8Array }>;
};

export type SealedEnvelope = {
	readonly kmsKeyArn: string;
	readonly encryptedDataKey: Buffer;
	readonly iv: Buffer;
	readonly ciphertext: Buffer;
	readonly authTag: Buffer;
	readonly contextVersion: number;
};

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const buildEncryptionContext = (
	workspaceId: string,
	kind: string,
): EncryptionContext => {
	const workspace = workspaceId.trim().toLowerCase();
	if (!UUID_PATTERN.test(workspace)) {
		throw new Error("vault_invalid_workspace_id: workspace id must be a UUID");
	}
	if (!/^[a-z0-9-]{1,64}$/.test(kind)) {
		throw new Error("vault_invalid_secret_kind: unexpected secret kind format");
	}
	return {
		purpose: ENCRYPTION_PURPOSE,
		workspace_id: workspace,
		secret_kind: kind,
	};
};

/** Canonical AAD: JSON with the context keys in sorted order, UTF-8. */
export const canonicalAad = (context: EncryptionContext): Buffer =>
	Buffer.from(
		JSON.stringify({
			purpose: context.purpose,
			secret_kind: context.secret_kind,
			workspace_id: context.workspace_id,
		}),
		"utf8",
	);

/** Lookup hash for meta-verify-token (the verify-token -> workspace route). */
export const verifyTokenLookupHash = (token: string): Buffer =>
	createHash("sha256").update(token, "utf8").digest();

const assertDataKey = (key: Uint8Array) => {
	if (key.byteLength !== DATA_KEY_BYTES) {
		throw new Error("vault_kms_error: data key is not 256 bits");
	}
};

/** AES-256-GCM under an already-held plaintext data key (the caller zeroes it). */
export const encryptWithDataKey = (
	dataKey: Uint8Array,
	context: EncryptionContext,
	plaintext: string,
): { iv: Buffer; ciphertext: Buffer; authTag: Buffer } => {
	assertDataKey(dataKey);
	const iv = randomBytes(ENVELOPE_IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", dataKey, iv, {
		authTagLength: ENVELOPE_TAG_BYTES,
	});
	cipher.setAAD(canonicalAad(context));
	const input = Buffer.from(plaintext, "utf8");
	try {
		const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
		return { iv, ciphertext, authTag: cipher.getAuthTag() };
	} finally {
		input.fill(0);
	}
};

/** AES-256-GCM open under a plaintext data key; any failure is vault_envelope_decrypt_failed. */
export const decryptWithDataKey = (
	dataKey: Uint8Array,
	context: EncryptionContext,
	envelope: Pick<SealedEnvelope, "iv" | "ciphertext" | "authTag">,
): string => {
	let output: Buffer | undefined;
	try {
		assertDataKey(dataKey);
		const decipher = createDecipheriv("aes-256-gcm", dataKey, envelope.iv, {
			authTagLength: ENVELOPE_TAG_BYTES,
		});
		decipher.setAAD(canonicalAad(context));
		decipher.setAuthTag(envelope.authTag);
		output = Buffer.concat([
			decipher.update(envelope.ciphertext),
			decipher.final(),
		]);
		return output.toString("utf8");
	} catch {
		throw new Error(
			"vault_envelope_decrypt_failed: the envelope does not authenticate for this workspace and kind",
		);
	} finally {
		output?.fill(0);
	}
};

const assertEnvelopeShape = (envelope: SealedEnvelope) => {
	if (envelope.contextVersion !== ENVELOPE_CONTEXT_VERSION) {
		throw new Error("vault_envelope_invalid: unsupported context version");
	}
	if (
		envelope.iv.byteLength !== ENVELOPE_IV_BYTES ||
		envelope.authTag.byteLength !== ENVELOPE_TAG_BYTES ||
		envelope.encryptedDataKey.byteLength === 0
	) {
		throw new Error("vault_envelope_invalid: malformed envelope");
	}
};

export const sealTenantSecret = async (input: {
	readonly kms: TenantSecretsKms;
	readonly keyId: string;
	readonly workspaceId: string;
	readonly kind: string;
	readonly plaintext: string;
}): Promise<SealedEnvelope> => {
	const context = buildEncryptionContext(input.workspaceId, input.kind);
	const dataKey = await input.kms.generateDataKey({
		keyId: input.keyId,
		encryptionContext: context,
	});
	try {
		const sealed = encryptWithDataKey(
			dataKey.plaintext,
			context,
			input.plaintext,
		);
		return {
			kmsKeyArn: dataKey.keyId,
			encryptedDataKey: Buffer.from(dataKey.ciphertextBlob),
			...sealed,
			contextVersion: ENVELOPE_CONTEXT_VERSION,
		};
	} finally {
		dataKey.plaintext.fill(0);
	}
};

export const openTenantSecret = async (input: {
	readonly kms: TenantSecretsKms;
	readonly keyId: string;
	readonly workspaceId: string;
	readonly kind: string;
	readonly envelope: SealedEnvelope;
}): Promise<string> => {
	const context = buildEncryptionContext(input.workspaceId, input.kind);
	assertEnvelopeShape(input.envelope);
	let dataKey: Uint8Array;
	try {
		// KeyId is always the configured key, never the stored ARN: a row edited
		// in the database cannot redirect Decrypt to another key.
		({ plaintext: dataKey } = await input.kms.decrypt({
			keyId: input.keyId,
			ciphertextBlob: input.envelope.encryptedDataKey,
			encryptionContext: context,
		}));
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("vault_")) {
			throw error;
		}
		throw new Error(
			"vault_envelope_decrypt_failed: KMS refused the data key for this workspace and kind",
		);
	}
	try {
		return decryptWithDataKey(dataKey, context, input.envelope);
	} finally {
		dataKey.fill(0);
	}
};
