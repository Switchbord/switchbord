import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1113: the AWS adapter. The SDK and the Vercel OIDC provider are mocked;
// no AWS call is made. Fake key ids never match the AKIA/ASIA patterns.
const sdk = vi.hoisted(() => {
	const sent: { name: string; input: Record<string, unknown> }[] = [];
	const constructed: Record<string, unknown>[] = [];
	const responses: { next?: (name: string) => unknown } = {};
	class KMSClient {
		constructor(config: Record<string, unknown>) {
			constructed.push(config);
		}
		async send(command: { name: string; input: Record<string, unknown> }) {
			sent.push({ name: command.name, input: command.input });
			return responses.next?.(command.name);
		}
	}
	class GenerateDataKeyCommand {
		readonly name = "GenerateDataKey";
		constructor(readonly input: Record<string, unknown>) {}
	}
	class DecryptCommand {
		readonly name = "Decrypt";
		constructor(readonly input: Record<string, unknown>) {}
	}
	return {
		sent,
		constructed,
		responses,
		KMSClient,
		GenerateDataKeyCommand,
		DecryptCommand,
	};
});
const oidc = vi.hoisted(() => ({
	awsCredentialsProvider: vi.fn(),
}));

vi.mock("@aws-sdk/client-kms", () => ({
	KMSClient: sdk.KMSClient,
	GenerateDataKeyCommand: sdk.GenerateDataKeyCommand,
	DecryptCommand: sdk.DecryptCommand,
}));
vi.mock("@vercel/oidc-aws-credentials-provider", () => oidc);

import { createAwsTenantSecretsKms } from "./aws-kms";
import { resolveTenantSecretsConfig } from "./config";

const ROLE_ARN = "arn:aws:iam::000000000000:role/sb12-vercel-secrets";
const KEY_ARN =
	"arn:aws:kms:eu-south-1:000000000000:key/11111111-2222-4333-8444-555555555555";
const CONTEXT = {
	purpose: "sb12-tenant-secret",
	workspace_id: "0f6c2a8e-3a52-4c1e-9d7b-0a1b2c3d4e5f",
	secret_kind: "meta-access-token",
};

beforeEach(() => {
	sdk.sent.length = 0;
	sdk.constructed.length = 0;
	sdk.responses.next = (name) =>
		name === "GenerateDataKey"
			? {
					Plaintext: new Uint8Array(32).fill(7),
					CiphertextBlob: new Uint8Array([1, 2, 3]),
					KeyId: KEY_ARN,
				}
			: { Plaintext: new Uint8Array(32).fill(7), KeyId: KEY_ARN };
	oidc.awsCredentialsProvider.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("createAwsTenantSecretsKms", () => {
	it("creates no client and makes no call until the first operation", () => {
		createAwsTenantSecretsKms(resolveTenantSecretsConfig({}));
		expect(sdk.constructed).toHaveLength(0);
		expect(oidc.awsCredentialsProvider).not.toHaveBeenCalled();
	});

	it("worker: default provider chain in the configured region; GenerateDataKey AES_256 + Decrypt with KeyId", async () => {
		const kms = createAwsTenantSecretsKms(resolveTenantSecretsConfig({}));
		const key = await kms.generateDataKey({
			keyId: "alias/sb12-tenant-secrets",
			encryptionContext: CONTEXT,
		});
		expect(key.keyId).toBe(KEY_ARN);
		await kms.decrypt({
			keyId: "alias/sb12-tenant-secrets",
			ciphertextBlob: new Uint8Array([1, 2, 3]),
			encryptionContext: CONTEXT,
		});
		expect(sdk.constructed).toHaveLength(1);
		expect(sdk.constructed[0]).toMatchObject({ region: "eu-south-1" });
		expect(sdk.constructed[0]?.credentials).toBeUndefined();
		expect(oidc.awsCredentialsProvider).not.toHaveBeenCalled();
		expect(sdk.sent).toEqual([
			{
				name: "GenerateDataKey",
				input: {
					KeyId: "alias/sb12-tenant-secrets",
					KeySpec: "AES_256",
					EncryptionContext: CONTEXT,
				},
			},
			{
				name: "Decrypt",
				input: {
					KeyId: "alias/sb12-tenant-secrets",
					CiphertextBlob: new Uint8Array([1, 2, 3]),
					EncryptionContext: CONTEXT,
				},
			},
		]);
	});

	it("Vercel: role session via @vercel/oidc-aws-credentials-provider with STS in the key region", async () => {
		const provider = vi.fn(async () => ({
			accessKeyId: "FAKEKEYIDFORTESTS01",
			secretAccessKey: "fake-secret-for-tests",
		}));
		oidc.awsCredentialsProvider.mockReturnValue(provider);
		const kms = createAwsTenantSecretsKms(
			resolveTenantSecretsConfig({ VERCEL: "1", VAULT_AWS_ROLE_ARN: ROLE_ARN }),
		);
		await kms.generateDataKey({
			keyId: "alias/sb12-tenant-secrets",
			encryptionContext: CONTEXT,
		});
		expect(oidc.awsCredentialsProvider).toHaveBeenCalledWith({
			roleArn: ROLE_ARN,
			roleSessionName: "sb12-vercel-secrets",
			clientConfig: { region: "eu-south-1" },
		});
		const credentials = sdk.constructed[0]
			?.credentials as () => Promise<unknown>;
		expect(typeof credentials).toBe("function");
		await expect(credentials()).resolves.toMatchObject({
			accessKeyId: "FAKEKEYIDFORTESTS01",
		});
	});

	it("logs a failed role session by error name and message only, then rethrows", async () => {
		const failure = new Error("token exchange refused");
		failure.name = "InvalidIdentityToken";
		oidc.awsCredentialsProvider.mockReturnValue(async () => {
			throw failure;
		});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const kms = createAwsTenantSecretsKms(
			resolveTenantSecretsConfig({ VERCEL: "1", VAULT_AWS_ROLE_ARN: ROLE_ARN }),
		);
		await kms.generateDataKey({
			keyId: "alias/sb12-tenant-secrets",
			encryptionContext: CONTEXT,
		});
		const credentials = sdk.constructed[0]
			?.credentials as () => Promise<unknown>;
		await expect(credentials()).rejects.toBe(failure);
		expect(errorSpy).toHaveBeenCalledWith(
			"[tenant-secrets] vercel-oidc: role session request failed:",
			"InvalidIdentityToken: token exchange refused",
		);
	});

	it("wraps SDK failures in vault_kms_error without the request payload", async () => {
		sdk.responses.next = () => {
			throw Object.assign(new Error("User is not authorized"), {
				name: "AccessDeniedException",
			});
		};
		const kms = createAwsTenantSecretsKms(resolveTenantSecretsConfig({}));
		const error = await kms
			.decrypt({
				keyId: "alias/sb12-tenant-secrets",
				ciphertextBlob: new Uint8Array([9, 9, 9]),
				encryptionContext: CONTEXT,
			})
			.catch((caught: unknown) => caught as Error);
		expect(error.message).toBe(
			"vault_kms_error: Decrypt failed (AccessDeniedException)",
		);
	});

	it("rejects a GenerateDataKey answer that is not a 256-bit key", async () => {
		sdk.responses.next = () => ({
			Plaintext: new Uint8Array(16),
			CiphertextBlob: new Uint8Array([1]),
			KeyId: KEY_ARN,
		});
		const kms = createAwsTenantSecretsKms(resolveTenantSecretsConfig({}));
		await expect(
			kms.generateDataKey({
				keyId: "alias/sb12-tenant-secrets",
				encryptionContext: CONTEXT,
			}),
		).rejects.toThrow(/^vault_kms_error: GenerateDataKey returned/);
	});
});
