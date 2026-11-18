/**
 * BORD-1113 (A8, C4): tenant-secret backend configuration.
 *
 * VAULT_BACKEND=supabase|kms (default supabase). Everything is read from the
 * environment at call time and validated; a bad value throws an error whose
 * message starts with `vault_`, so the read path surfaces it instead of
 * falling back. Error messages never echo the configured values.
 */

export type VaultBackend = "supabase" | "kms";

type Env = Readonly<Record<string, string | undefined>>;

export const DEFAULT_TENANT_SECRETS_KMS_KEY_ID = "alias/sb12-tenant-secrets";
export const DEFAULT_TENANT_SECRETS_REGION = "eu-south-1";

/** Reader label stored in app_private.tenant_secret_reads (never PII). */
export const TENANT_SECRET_READER_PATTERN =
	/^(vercel:[A-Za-z0-9._-]{1,64}|worker|script)$/;

const KEY_ID_PATTERN =
	/^(alias\/[A-Za-z0-9/_-]{1,250}|arn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:(key|alias)\/[A-Za-z0-9/_-]{1,250}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;
const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d$/;
const ROLE_ARN_PATTERN =
	/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;

const configError = (message: string) =>
	new Error(`vault_kms_config_error: ${message}`);

/**
 * Resolves the backend. `DB_BACKEND=bridge` (Aurora behind the PostgREST
 * bridge) has no Supabase Vault, so it requires `VAULT_BACKEND=kms`.
 */
export const resolveVaultBackend = (env: Env = process.env): VaultBackend => {
	// Trimmed like DB_BACKEND: a dashboard value saved with a trailing newline
	// (`kms\n`) must not throw on every secret operation.
	const raw = env.VAULT_BACKEND?.trim();
	let backend: VaultBackend;
	if (raw === undefined || raw === "" || raw === "supabase") {
		backend = "supabase";
	} else if (raw === "kms") {
		backend = "kms";
	} else {
		throw new Error(
			'vault_backend_invalid: VAULT_BACKEND must be "supabase" (default) or "kms"',
		);
	}
	if (env.DB_BACKEND?.trim() === "bridge" && backend !== "kms") {
		throw new Error(
			"vault_backend_requires_kms: DB_BACKEND=bridge needs VAULT_BACKEND=kms (Supabase Vault does not exist on Aurora)",
		);
	}
	return backend;
};

export type TenantSecretsCredentialSource = "vercel-oidc" | "default-chain";

export type TenantSecretsConfig = {
	readonly keyId: string;
	readonly region: string;
	readonly credentialSource: TenantSecretsCredentialSource;
	readonly roleArn: string | undefined;
	readonly reader: string;
};

export const resolveTenantSecretReader = (env: Env = process.env): string => {
	const explicit = env.TENANT_SECRETS_READER?.trim();
	if (explicit) {
		if (!TENANT_SECRET_READER_PATTERN.test(explicit)) {
			throw configError(
				'TENANT_SECRETS_READER must be "worker", "script" or "vercel:<project>"',
			);
		}
		return explicit;
	}
	if (env.VERCEL === "1") {
		const project = env.VERCEL_PROJECT_ID?.trim() ?? "";
		return /^[A-Za-z0-9._-]{1,64}$/.test(project)
			? `vercel:${project}`
			: "vercel:unknown";
	}
	return "worker";
};

export const resolveTenantSecretsConfig = (
	env: Env = process.env,
): TenantSecretsConfig => {
	const keyId =
		env.TENANT_SECRETS_KMS_KEY_ID?.trim() || DEFAULT_TENANT_SECRETS_KMS_KEY_ID;
	if (!KEY_ID_PATTERN.test(keyId)) {
		throw configError(
			"TENANT_SECRETS_KMS_KEY_ID must be a KMS key id, key ARN, alias/<name> or alias ARN",
		);
	}
	const region =
		env.TENANT_SECRETS_AWS_REGION?.trim() || DEFAULT_TENANT_SECRETS_REGION;
	if (!REGION_PATTERN.test(region)) {
		throw configError(
			"TENANT_SECRETS_AWS_REGION must be an AWS region code (eu-south-1)",
		);
	}
	const roleArn = env.VAULT_AWS_ROLE_ARN?.trim() || undefined;
	// Vercel functions exchange their OIDC token for a role session; any other
	// host (the ECS worker) keeps the SDK default chain, so a leaked role ARN
	// never moves the worker off its task role.
	const credentialSource: TenantSecretsCredentialSource =
		env.VERCEL === "1" && roleArn ? "vercel-oidc" : "default-chain";
	if (
		credentialSource === "vercel-oidc" &&
		!ROLE_ARN_PATTERN.test(roleArn ?? "")
	) {
		throw configError(
			"VAULT_AWS_ROLE_ARN must be an IAM role ARN (arn:aws:iam::<account>:role/<name>)",
		);
	}
	return {
		keyId,
		region,
		credentialSource,
		roleArn: credentialSource === "vercel-oidc" ? roleArn : undefined,
		reader: resolveTenantSecretReader(env),
	};
};
