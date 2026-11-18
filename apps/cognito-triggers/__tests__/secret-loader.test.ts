// Default Secrets Manager loader: the SDK comes from the Lambda runtime; here
// it is mocked (no AWS calls).
import { describe, expect, test, vi } from "vitest";
import { loadSecretFromSecretsManager } from "../src/secret";
import { SECRET_ARN } from "./harness";

const sdk = vi.hoisted(() => ({ send: vi.fn(), clients: 0 }));

vi.mock("@aws-sdk/client-secrets-manager", () => ({
	SecretsManagerClient: class {
		constructor() {
			sdk.clients += 1;
		}
		send = sdk.send;
	},
	GetSecretValueCommand: class {
		constructor(readonly input: unknown) {}
	},
}));

describe("loadSecretFromSecretsManager", () => {
	test("reads SB_IDENTITY_SECRET_ARN with the caller's abort signal, one client per container", async () => {
		sdk.send.mockResolvedValue({ SecretString: '{"hmacSecret":"x"}' });
		const signal = new AbortController().signal;
		await expect(
			loadSecretFromSecretsManager(SECRET_ARN, signal),
		).resolves.toBe('{"hmacSecret":"x"}');
		await loadSecretFromSecretsManager(SECRET_ARN, signal);
		expect(sdk.send).toHaveBeenCalledWith(
			expect.objectContaining({ input: { SecretId: SECRET_ARN } }),
			{ abortSignal: signal },
		);
		expect(sdk.clients).toBe(1);
	});

	test("a binary-only secret is rejected", async () => {
		sdk.send.mockResolvedValue({ SecretBinary: new Uint8Array([1]) });
		await expect(
			loadSecretFromSecretsManager(SECRET_ARN, new AbortController().signal),
		).rejects.toThrow();
	});
});
