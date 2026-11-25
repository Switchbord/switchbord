/**
 * BORD-1113: the AWS KMS adapter (GenerateDataKey + Decrypt only).
 *
 * Credentials: on Vercel (VERCEL=1 and VAULT_AWS_ROLE_ARN set) the function's
 * OIDC token is exchanged for a role session by
 * `@vercel/oidc-aws-credentials-provider` with STS in the key's region;
 * anywhere else the SDK default chain (the ECS worker task role). Both SDK
 * packages are imported lazily, so nothing AWS is loaded or called at import
 * time, or ever while VAULT_BACKEND is unset.
 */
import type { TenantSecretsConfig } from "./config";
import type { TenantSecretsKms } from "./envelope";

const ROLE_SESSION_NAME = "sb12-vercel-secrets";

type KmsModule = typeof import("@aws-sdk/client-kms");
type KmsClientInstance = InstanceType<KmsModule["KMSClient"]>;

const describeError = (error: unknown): string =>
	error instanceof Error ? error.name || "Error" : "unknown error";

const vercelOidcCredentials = async (config: TenantSecretsConfig) => {
	const { awsCredentialsProvider } = await import(
		"@vercel/oidc-aws-credentials-provider"
	);
	const provider = awsCredentialsProvider({
		roleArn: config.roleArn ?? "",
		roleSessionName: ROLE_SESSION_NAME,
		clientConfig: { region: config.region },
	});
	return async () => {
		try {
			return await provider();
		} catch (error) {
			// Make a failed role session visible; the call still fails closed.
			// Error name and message only, never a token or credentials.
			console.error(
				"[tenant-secrets] vercel-oidc: role session request failed:",
				error instanceof Error
					? `${error.name}: ${error.message}`
					: "unknown error",
			);
			throw error;
		}
	};
};

export const createAwsTenantSecretsKms = (
	config: TenantSecretsConfig,
): TenantSecretsKms => {
	let client:
		| Promise<{ sdk: KmsModule; client: KmsClientInstance }>
		| undefined;
	const getClient = () => {
		client ??= (async () => {
			const sdk = await import("@aws-sdk/client-kms");
			const credentials =
				config.credentialSource === "vercel-oidc"
					? await vercelOidcCredentials(config)
					: undefined;
			return {
				sdk,
				client: new sdk.KMSClient({
					region: config.region,
					...(credentials ? { credentials } : {}),
				}),
			};
		})().catch((error: unknown) => {
			client = undefined;
			throw error;
		});
		return client;
	};

	return {
		async generateDataKey({ keyId, encryptionContext }) {
			const { sdk, client: kms } = await getClient();
			let output:
				| {
						readonly Plaintext?: Uint8Array;
						readonly CiphertextBlob?: Uint8Array;
						readonly KeyId?: string;
				  }
				| undefined;
			try {
				output = await kms.send(
					new sdk.GenerateDataKeyCommand({
						KeyId: keyId,
						KeySpec: "AES_256",
						EncryptionContext: { ...encryptionContext },
					}),
				);
			} catch (error) {
				throw new Error(
					`vault_kms_error: GenerateDataKey failed (${describeError(error)})`,
				);
			}
			if (
				output?.Plaintext?.byteLength !== 32 ||
				!output.CiphertextBlob?.byteLength ||
				!output.KeyId
			) {
				output?.Plaintext?.fill(0);
				throw new Error(
					"vault_kms_error: GenerateDataKey returned no 256-bit data key",
				);
			}
			return {
				plaintext: output.Plaintext,
				ciphertextBlob: output.CiphertextBlob,
				keyId: output.KeyId,
			};
		},
		async decrypt({ keyId, ciphertextBlob, encryptionContext }) {
			const { sdk, client: kms } = await getClient();
			let output: { Plaintext?: Uint8Array } | undefined;
			try {
				output = await kms.send(
					new sdk.DecryptCommand({
						KeyId: keyId,
						CiphertextBlob: ciphertextBlob,
						EncryptionContext: { ...encryptionContext },
					}),
				);
			} catch (error) {
				throw new Error(
					`vault_kms_error: Decrypt failed (${describeError(error)})`,
				);
			}
			if (!output?.Plaintext?.byteLength) {
				throw new Error("vault_kms_error: Decrypt returned no plaintext");
			}
			return { plaintext: output.Plaintext };
		},
	};
};
