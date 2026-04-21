import { randomUUID } from "node:crypto";
import type {
	CredentialValidationStatus,
	WorkspaceSecretKind,
} from "@repo/domain";
import { Pool } from "pg";
import { keys } from "../keys";

type ValidationDetails = {
	readonly endpoint?: string;
	readonly phone_number_id?: string;
	readonly response_code?: number;
	readonly error_type?: string;
	readonly verified_name?: string;
	readonly display_phone_number?: string;
	readonly checked_at?: string;
};

type SecretBindingRow = {
	readonly secret_kind: WorkspaceSecretKind;
	readonly masked_hint: string | null;
	readonly last_validated_at: string | null;
	readonly validation_status: CredentialValidationStatus;
	readonly last_error_code: string | null;
	readonly last_error_message: string | null;
	readonly last_validated_details: string | null;
	readonly rotated_at: string | null;
};

type SecretMaterialRow = {
	readonly decrypted_secret: string;
};

type WorkspaceSecretBinding = {
	readonly kind: WorkspaceSecretKind;
	readonly maskedHint?: string;
	readonly lastValidatedAt?: string;
	readonly validationStatus: CredentialValidationStatus;
	readonly lastErrorCode?: string;
	readonly errorMessage?: string;
	readonly validationDetails?: ValidationDetails;
	readonly rotatedAt?: string;
};

let pool: Pool | null = null;

const workspaceSecretNames: Record<WorkspaceSecretKind, string> = {
	"meta-access-token": "Meta access token",
	"meta-verify-token": "Meta verify token",
	"webhook-signing-secret": "Webhook signing secret",
	"openai-api-key": "OpenAI API key",
	"anthropic-api-key": "Anthropic API key",
	"openrouter-api-key": "OpenRouter API key",
};

const assertDatabaseUrl = () => {
	const databaseUrl = keys().SUPABASE_DB_URL?.trim();

	if (!databaseUrl) {
		throw new Error("supabase_db_url_missing");
	}

	return databaseUrl;
};

const hasDatabaseUrl = () => Boolean(keys().SUPABASE_DB_URL?.trim());

/**
 * SELF_HOSTED mode allows env-var fallback for secret resolution.
 *
 * - SaaS (default): Secrets MUST come from the per-workspace vault. Missing
 *   vault entries throw loudly — no silent cross-tenant leakage via shared env vars.
 * - Self-hosted (SELF_HOSTED=true): Vault is optional; env vars serve as the
 *   single-tenant fallback, which is safe because there is only one workspace.
 */
const isSelfHosted = () => keys().SELF_HOSTED === "true";

// Startup observability: warn once in production when the direct DB URL is absent.
if (process.env.NODE_ENV === "production" && !hasDatabaseUrl()) {
	if (isSelfHosted()) {
		console.info(
			"[vault-store] Self-hosted mode: SUPABASE_DB_URL not set. " +
				"Secret reads will use environment variable fallbacks.",
		);
	} else {
		console.warn(
			"[vault-store] SUPABASE_DB_URL is not set in production. " +
				"Workspace secret reads will fall back to environment variables. " +
				"Set SUPABASE_DB_URL to enable the Supabase Vault secret store.",
		);
	}
}

const getPool = () => {
	if (pool) {
		return pool;
	}

	pool = new Pool({
		connectionString: assertDatabaseUrl(),
		max: 3,
		ssl:
			process.env.NODE_ENV === "production"
				? {
						rejectUnauthorized: true,
					}
				: undefined,
	});

	return pool;
};

const secretVaultName = (workspaceId: string, kind: WorkspaceSecretKind) =>
	`gb_fu_charles_${workspaceId}_${kind.replaceAll("-", "_")}`;

const describeSecret = (workspaceId: string, kind: WorkspaceSecretKind) =>
	`Workspace ${workspaceId} ${workspaceSecretNames[kind]}`;

const maskSecret = (secret: string) => {
	const trimmed = secret.trim();

	if (trimmed.length <= 4) {
		return "••••";
	}

	return `••••${trimmed.slice(-4)}`;
};

const toBinding = (row: SecretBindingRow): WorkspaceSecretBinding => ({
	kind: row.secret_kind,
	maskedHint: row.masked_hint ?? undefined,
	lastValidatedAt: row.last_validated_at ?? undefined,
	validationStatus: row.validation_status,
	lastErrorCode: row.last_error_code ?? undefined,
	errorMessage: row.last_error_message ?? undefined,
	validationDetails: row.last_validated_details
		? (JSON.parse(row.last_validated_details) as ValidationDetails)
		: undefined,
	rotatedAt: row.rotated_at ?? undefined,
});

export const listWorkspaceSecretBindings = async (
	workspaceId: string,
): Promise<readonly WorkspaceSecretBinding[]> => {
	if (!hasDatabaseUrl()) {
		return [];
	}

	try {
		const result = await getPool().query<SecretBindingRow>(
			`
				select
					secret_kind,
					masked_hint,
					last_validated_at::text,
					validation_status,
					last_error_code,
					last_error_message,
					last_validated_details::text,
					rotated_at::text
				from app_private.workspace_secret_bindings
				where workspace_id = $1
			`,
			[workspaceId],
		);

		return result.rows.map(toBinding);
	} catch {
		return [];
	}
};

export const storeWorkspaceSecret = async (input: {
	readonly workspaceId: string;
	readonly actorUserId?: string;
	readonly kind: WorkspaceSecretKind;
	readonly secret: string;
}) => {
	const client = await getPool().connect();
	const secret = input.secret.trim();

	if (!secret) {
		throw new Error("secret_value_required");
	}

	try {
		await client.query("begin");
		await client.query("SET LOCAL ROLE service_role");

		const existing = await client.query<{
			readonly id: string;
			readonly vault_secret_id: string;
		}>(
			`
				select id, vault_secret_id::text
				from app_private.workspace_secret_bindings
				where workspace_id = $1
					and secret_kind = $2
				for update
			`,
			[input.workspaceId, input.kind],
		);

		const maskedHint = maskSecret(secret);
		const vaultName = secretVaultName(input.workspaceId, input.kind);
		const description = describeSecret(input.workspaceId, input.kind);

		if (existing.rowCount === 0) {
			const created = await client.query<{ readonly create_secret: string }>(
				`
					select vault.create_secret($1::text, $2::text, $3::text)
				`,
				[secret, vaultName, description],
			);
			const vaultSecretId = created.rows[0]?.create_secret;

			if (!vaultSecretId) {
				throw new Error("vault_secret_create_failed");
			}

			await client.query(
				`
					insert into app_private.workspace_secret_bindings (
						id,
						workspace_id,
						secret_kind,
						vault_secret_id,
						masked_hint,
						created_by,
						rotated_by,
						rotated_at,
						validation_status,
						last_error_code
					)
					values ($1, $2, $3, $4::uuid, $5, $6::uuid, $6::uuid, timezone('utc', now()), 'unknown', null)
				`,
				[
					randomUUID(),
					input.workspaceId,
					input.kind,
					vaultSecretId,
					maskedHint,
					input.actorUserId ?? null,
				],
			);
		} else {
			const binding = existing.rows[0];
			await client.query(
				`
					select vault.update_secret($1::uuid, $2::text, $3::text, $4::text)
				`,
				[binding.vault_secret_id, secret, vaultName, description],
			);
			await client.query(
				`
					update app_private.workspace_secret_bindings
					set
						masked_hint = $3,
						rotated_by = $4::uuid,
						rotated_at = timezone('utc', now()),
						updated_at = timezone('utc', now()),
						validation_status = 'unknown',
						last_error_code = null
					where workspace_id = $1
						and secret_kind = $2
				`,
				[input.workspaceId, input.kind, maskedHint, input.actorUserId ?? null],
			);
		}

		await client.query("commit");
	} catch (error) {
		await client.query("rollback");
		throw error;
	} finally {
		client.release();
	}
};

export const readWorkspaceSecret = async (input: {
	readonly workspaceId: string;
	readonly kind: WorkspaceSecretKind;
	readonly fallbackValue?: string;
}): Promise<string | undefined> => {
	if (!hasDatabaseUrl()) {
		if (isSelfHosted()) {
			return input.fallbackValue?.trim() ?? undefined;
		}
		throw new Error(
			`vault_unavailable: Cannot resolve workspace secret "${input.kind}" ` +
				`— SUPABASE_DB_URL is not set. Set SELF_HOSTED=true to enable env-var fallback, ` +
				`or configure SUPABASE_DB_URL for vault-based secret resolution.`,
		);
	}

	try {
		// Use a dedicated client so we can SET ROLE for vault decryption access.
		// switchbord_vault_reader has vault grants + service_role membership; the
		// SET ROLE elevates the session so vault._crypto_aead_det_decrypt succeeds.
		const client = await getPool().connect();
		let result: import("pg").QueryResult<SecretMaterialRow>;
		try {
			await client.query("SET LOCAL ROLE service_role");
			result = await client.query<SecretMaterialRow>(
				`
				select secrets.decrypted_secret
				from app_private.workspace_secret_bindings bindings
				join vault.decrypted_secrets secrets
				on secrets.id = bindings.vault_secret_id
				where bindings.workspace_id = $1
				and bindings.secret_kind = $2
			limit 1
			`,
				[input.workspaceId, input.kind],
			);
		} finally {
			client.release();
		}

		const vaultSecret = result.rows[0]?.decrypted_secret?.trim();
		if (vaultSecret) {
			return vaultSecret;
		}

		if (isSelfHosted()) {
			return input.fallbackValue?.trim() ?? undefined;
		}
		throw new Error(
			`vault_secret_missing: No vault entry for "${input.kind}" in workspace ${input.workspaceId}. ` +
				`Set SELF_HOSTED=true to enable env-var fallback, or store the secret via the workspace settings UI.`,
		);
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("vault_")) {
			throw error;
		}
		if (isSelfHosted()) {
			return input.fallbackValue?.trim() ?? undefined;
		}
		throw new Error(
			`vault_read_error: Failed to read "${input.kind}" from vault for workspace ${input.workspaceId}. ` +
				`Set SELF_HOSTED=true to enable env-var fallback.`,
		);
	}
};

export const updateWorkspaceSecretValidation = async (input: {
	readonly workspaceId: string;
	readonly kind: WorkspaceSecretKind;
	readonly lastErrorCode?: string;
	readonly validationStatus: CredentialValidationStatus;
	readonly errorMessage?: string;
	readonly validationDetails?: ValidationDetails;
}) => {
	if (!hasDatabaseUrl()) {
		return;
	}

	try {
		await getPool().query(
			`
			update app_private.workspace_secret_bindings
			set
				last_validated_at = timezone('utc', now()),
				updated_at = timezone('utc', now()),
				validation_status = $3,
				last_error_code = $4,
				last_error_message = $5,
				last_validated_details = $6::jsonb
			where workspace_id = $1
				and secret_kind = $2
		`,
			[
				input.workspaceId,
				input.kind,
				input.validationStatus,
				input.lastErrorCode ?? null,
				input.errorMessage ?? null,
				input.validationDetails
					? JSON.stringify(input.validationDetails)
					: null,
			],
		);
	} catch {
		return;
	}
};

/**
 * Given a verify token value submitted by Meta during webhook verification,
 * find the workspace_id that owns it. Returns undefined if no match.
 *
 * This is needed because Meta's webhook GET has no auth context — we must
 * match the hub.verify_token against workspace vault entries to route correctly.
 */
export const resolveWorkspaceByVerifyToken = async (
	verifyToken: string,
): Promise<string | undefined> => {
	if (!hasDatabaseUrl() || !verifyToken) {
		return undefined;
	}

	try {
		const client = await getPool().connect();
		let result: import("pg").QueryResult<{ workspace_id: string }>;
		try {
			await client.query("SET LOCAL ROLE service_role");
			result = await client.query<{ workspace_id: string }>(
				`
			select bindings.workspace_id
			from app_private.workspace_secret_bindings bindings
			join vault.decrypted_secrets secrets
				on secrets.id = bindings.vault_secret_id
			where bindings.secret_kind = 'meta-verify-token'
				and secrets.decrypted_secret = $1
			limit 1
			`,
				[verifyToken],
			);
		} finally {
			client.release();
		}

		return result.rows[0]?.workspace_id ?? undefined;
	} catch {
		return undefined;
	}
};
