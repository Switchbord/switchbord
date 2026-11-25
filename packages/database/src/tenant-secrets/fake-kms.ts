/**
 * BORD-1113: in-memory stand-in for AWS KMS (GenerateDataKey + Decrypt) used by
 * the unit tests, the pg-tests and the Vault->KMS migration tests. TEST ONLY:
 * nothing in the runtime imports this file. It binds every data key to its
 * encryption context like KMS does, so a context swap fails at Decrypt, and it
 * records the plaintext data keys it hands out so tests can assert zeroing.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { EncryptionContext, TenantSecretsKms } from "./envelope";

export const FAKE_KMS_KEY_ALIAS = "alias/sb12-tenant-secrets";
export const FAKE_KMS_KEY_ARN =
	"arn:aws:kms:eu-south-1:000000000000:key/11111111-2222-4333-8444-555555555555";

export type FakeTenantSecretsKms = TenantSecretsKms & {
	readonly keyArn: string;
	readonly calls: { generateDataKey: number; decrypt: number };
	readonly requests: {
		op: "GenerateDataKey" | "Decrypt";
		keyId: string;
		encryptionContext: EncryptionContext;
	}[];
	readonly issuedPlaintextKeys: Uint8Array[];
	/** Re-wraps a data key under another context (simulates a KMS that ignored the context). */
	rewrapForTest(
		ciphertextBlob: Uint8Array,
		contexts: { from: EncryptionContext; to: EncryptionContext },
	): Buffer;
};

const contextBytes = (context: EncryptionContext) =>
	Buffer.from(
		JSON.stringify(
			Object.entries(context).sort(([a], [b]) => (a < b ? -1 : 1)),
		),
		"utf8",
	);

class FakeInvalidCiphertextException extends Error {
	override name = "InvalidCiphertextException";
}

export const createFakeTenantSecretsKms = (
	options: { readonly keyArn?: string; readonly alias?: string } = {},
): FakeTenantSecretsKms => {
	const keyArn = options.keyArn ?? FAKE_KMS_KEY_ARN;
	const alias = options.alias ?? FAKE_KMS_KEY_ALIAS;
	const masterKey = randomBytes(32);
	const calls = { generateDataKey: 0, decrypt: 0 };
	const requests: FakeTenantSecretsKms["requests"] = [];
	const issuedPlaintextKeys: Uint8Array[] = [];

	const assertKey = (keyId: string) => {
		if (keyId !== alias && keyId !== keyArn) {
			throw Object.assign(new Error("fake KMS: key not found"), {
				name: "NotFoundException",
			});
		}
	};
	const wrap = (dataKey: Uint8Array, context: EncryptionContext): Buffer => {
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
		cipher.setAAD(contextBytes(context));
		const body = Buffer.concat([cipher.update(dataKey), cipher.final()]);
		return Buffer.concat([iv, cipher.getAuthTag(), body]);
	};
	const unwrap = (blob: Uint8Array, context: EncryptionContext): Uint8Array => {
		const buffer = Buffer.from(blob);
		try {
			const decipher = createDecipheriv(
				"aes-256-gcm",
				masterKey,
				buffer.subarray(0, 12),
			);
			decipher.setAAD(contextBytes(context));
			decipher.setAuthTag(buffer.subarray(12, 28));
			return new Uint8Array(
				Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]),
			);
		} catch {
			throw new FakeInvalidCiphertextException("fake KMS: invalid ciphertext");
		}
	};

	return {
		keyArn,
		calls,
		requests,
		issuedPlaintextKeys,
		async generateDataKey({ keyId, encryptionContext }) {
			calls.generateDataKey += 1;
			requests.push({
				op: "GenerateDataKey",
				keyId,
				encryptionContext: { ...encryptionContext },
			});
			assertKey(keyId);
			const plaintext = new Uint8Array(randomBytes(32));
			issuedPlaintextKeys.push(plaintext);
			return {
				plaintext,
				ciphertextBlob: wrap(plaintext, encryptionContext),
				keyId: keyArn,
			};
		},
		async decrypt({ keyId, ciphertextBlob, encryptionContext }) {
			calls.decrypt += 1;
			requests.push({
				op: "Decrypt",
				keyId,
				encryptionContext: { ...encryptionContext },
			});
			assertKey(keyId);
			const plaintext = unwrap(ciphertextBlob, encryptionContext);
			issuedPlaintextKeys.push(plaintext);
			return { plaintext };
		},
		rewrapForTest(ciphertextBlob, { from, to }) {
			const dataKey = unwrap(ciphertextBlob, from);
			try {
				return wrap(dataKey, to);
			} finally {
				dataKey.fill(0);
			}
		},
	};
};
