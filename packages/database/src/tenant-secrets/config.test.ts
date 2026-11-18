import { describe, expect, it } from "vitest";
import {
	DEFAULT_TENANT_SECRETS_KMS_KEY_ID,
	DEFAULT_TENANT_SECRETS_REGION,
	resolveTenantSecretReader,
	resolveTenantSecretsConfig,
	resolveVaultBackend,
} from "./config";

// BORD-1113: VAULT_BACKEND=supabase|kms (default supabase); every
// misconfiguration throws instead of silently picking a backend.
describe("resolveVaultBackend", () => {
	it("defaults to supabase when unset or empty", () => {
		expect(resolveVaultBackend({})).toBe("supabase");
		expect(resolveVaultBackend({ VAULT_BACKEND: "" })).toBe("supabase");
		expect(resolveVaultBackend({ VAULT_BACKEND: "supabase" })).toBe("supabase");
		expect(resolveVaultBackend({ VAULT_BACKEND: "kms" })).toBe("kms");
	});

	it("trims surrounding whitespace like DB_BACKEND (a Vercel value saved with a trailing newline)", () => {
		for (const value of ["kms\n", " kms ", "\tkms\r\n"]) {
			expect(resolveVaultBackend({ VAULT_BACKEND: value })).toBe("kms");
		}
		for (const value of ["supabase\n", " supabase ", "\n", "   "]) {
			expect(resolveVaultBackend({ VAULT_BACKEND: value })).toBe("supabase");
		}
		expect(
			resolveVaultBackend({ DB_BACKEND: "bridge\n", VAULT_BACKEND: "kms\n" }),
		).toBe("kms");
		expect(() =>
			resolveVaultBackend({
				DB_BACKEND: "bridge",
				VAULT_BACKEND: "supabase\n",
			}),
		).toThrow(/^vault_backend_requires_kms/);
	});

	it("throws on any other value without echoing it", () => {
		for (const value of [
			"KMS",
			"vault",
			"aws",
			"off",
			"k ms",
			"kms\nkms",
			"kms,supabase",
		]) {
			expect(() => resolveVaultBackend({ VAULT_BACKEND: value })).toThrow(
				/^vault_backend_invalid/,
			);
		}
		try {
			resolveVaultBackend({ VAULT_BACKEND: "unexpected-value-xyz" });
		} catch (error) {
			expect((error as Error).message).not.toContain("unexpected-value-xyz");
		}
	});

	it("refuses DB_BACKEND=bridge unless VAULT_BACKEND=kms (no Vault on Aurora)", () => {
		expect(() => resolveVaultBackend({ DB_BACKEND: "bridge" })).toThrow(
			/^vault_backend_requires_kms/,
		);
		expect(() =>
			resolveVaultBackend({ DB_BACKEND: "bridge", VAULT_BACKEND: "supabase" }),
		).toThrow(/^vault_backend_requires_kms/);
		expect(
			resolveVaultBackend({ DB_BACKEND: "bridge", VAULT_BACKEND: "kms" }),
		).toBe("kms");
		expect(resolveVaultBackend({ DB_BACKEND: "supabase" })).toBe("supabase");
	});
});

describe("resolveTenantSecretsConfig", () => {
	it("uses the C4 defaults: alias/sb12-tenant-secrets in eu-south-1", () => {
		expect(DEFAULT_TENANT_SECRETS_KMS_KEY_ID).toBe("alias/sb12-tenant-secrets");
		expect(DEFAULT_TENANT_SECRETS_REGION).toBe("eu-south-1");
		expect(resolveTenantSecretsConfig({})).toEqual({
			keyId: "alias/sb12-tenant-secrets",
			region: "eu-south-1",
			credentialSource: "default-chain",
			roleArn: undefined,
			reader: "worker",
		});
	});

	it("uses the Vercel OIDC role only when VERCEL=1 and VAULT_AWS_ROLE_ARN are both set", () => {
		const roleArn = "arn:aws:iam::000000000000:role/sb12-vercel-secrets";
		expect(
			resolveTenantSecretsConfig({ VERCEL: "1", VAULT_AWS_ROLE_ARN: roleArn })
				.credentialSource,
		).toBe("vercel-oidc");
		// A leaked role ARN never moves the ECS worker off its task role.
		expect(
			resolveTenantSecretsConfig({ VAULT_AWS_ROLE_ARN: roleArn })
				.credentialSource,
		).toBe("default-chain");
		expect(resolveTenantSecretsConfig({ VERCEL: "1" }).credentialSource).toBe(
			"default-chain",
		);
	});

	it("fails closed on a malformed key id, region or role ARN", () => {
		for (const env of [
			{ TENANT_SECRETS_KMS_KEY_ID: "sb12-tenant-secrets" },
			{ TENANT_SECRETS_KMS_KEY_ID: "alias/" },
			{ TENANT_SECRETS_AWS_REGION: "milan" },
			{ VERCEL: "1", VAULT_AWS_ROLE_ARN: "sb12-vercel-secrets" },
		]) {
			expect(() => resolveTenantSecretsConfig(env)).toThrow(
				/^vault_kms_config_error/,
			);
		}
		expect(
			resolveTenantSecretsConfig({
				TENANT_SECRETS_KMS_KEY_ID:
					"arn:aws:kms:eu-south-1:000000000000:key/11111111-2222-4333-8444-555555555555",
			}).keyId,
		).toMatch(/^arn:aws:kms:/);
	});
});

describe("resolveTenantSecretReader (audit label, never PII)", () => {
	it("labels Vercel functions by project, everything else as the worker", () => {
		expect(
			resolveTenantSecretReader({
				VERCEL: "1",
				VERCEL_PROJECT_ID: "prj_Synthetic01",
			}),
		).toBe("vercel:prj_Synthetic01");
		expect(resolveTenantSecretReader({ VERCEL: "1" })).toBe("vercel:unknown");
		expect(resolveTenantSecretReader({})).toBe("worker");
	});

	it("accepts an explicit TENANT_SECRETS_READER only when it matches the label grammar", () => {
		expect(resolveTenantSecretReader({ TENANT_SECRETS_READER: "script" })).toBe(
			"script",
		);
		expect(
			resolveTenantSecretReader({
				TENANT_SECRETS_READER: "vercel:switchbord-app",
			}),
		).toBe("vercel:switchbord-app");
		for (const bad of [
			"someone@example.test",
			"vercel:",
			"admin",
			"x".repeat(80),
		]) {
			expect(() =>
				resolveTenantSecretReader({ TENANT_SECRETS_READER: bad }),
			).toThrow(/^vault_kms_config_error/);
		}
	});
});
