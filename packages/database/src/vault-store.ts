import { randomUUID } from "node:crypto";
import type {
	CredentialValidationStatus,
	WorkspaceSecretKind,
} from "@repo/domain";
import { Pool } from "pg";
import { keys } from "../keys";
import { createAdminClient } from "./admin-client";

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

// ── In-process TTL cache for readWorkspaceSecret (BORD-693) ────────────────
// Hot worker paths (message.dispatch, agent.run, campaign.responder.draft)
// repeatedly call readWorkspaceSecret with identical (workspaceId, kind).
// Each call is a Supabase RPC round-trip; caching shaves ~5-10ms per call
// and protects Supabase from concurrency-multiplied pressure.
//
// Cache is keyed by `${workspaceId}::${kind}` so cross-tenant leakage is
// structurally impossible. Errors are NEVER cached. Negative entries
// (allowMissing fallbacks, self-hosted-no-supabase fallbacks) use a much
// shorter TTL so rotation/configuration changes still propagate quickly.
//
// Secret rotation invalidates explicitly via storeWorkspaceSecret's post-commit
// hook (see below) and via the exported invalidate* helpers for callers that
// know they have rotated a secret out-of-band.

type CachedSecret = {
	readonly value: string | undefined;
	readonly expiresAt: number;
	readonly isMiss: boolean;
};

const vaultSecretCache = new Map<string, CachedSecret>();

const cacheKey = (workspaceId: string, kind: WorkspaceSecretKind) =>
	`${workspaceId}::${kind}`;

const parsePositiveFinite = (raw: string | undefined, fallback: number) => {
	if (raw === undefined || raw === "") {
		return fallback;
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed < 0) {
		return fallback;
	}
	return parsed;
};

const getPositiveTtlMs = () =>
	parsePositiveFinite(process.env.VAULT_SECRET_CACHE_TTL_MS, 60_000);

const getNegativeTtlMs = () =>
	parsePositiveFinite(process.env.VAULT_SECRET_CACHE_NEG_TTL_MS, 5_000);

// Module-mutable clock so tests can advance time deterministically without
// touching real timers or Date.now globally.
let clock: () => number = () => Date.now();

const cacheStats = {
	hits: 0,
	misses: 0,
	negativeHits: 0,
	invalidations: 0,
};

const getCachedSecret = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
): CachedSecret | undefined => {
	const entry = vaultSecretCache.get(cacheKey(workspaceId, kind));
	if (!entry) {
		return undefined;
	}
	if (entry.expiresAt <= clock()) {
		vaultSecretCache.delete(cacheKey(workspaceId, kind));
		return undefined;
	}
	return entry;
};

const setCachedSecret = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
	value: string | undefined,
	isMiss: boolean,
): void => {
	const ttl = isMiss ? getNegativeTtlMs() : getPositiveTtlMs();
	// TTL=0 disables the cache entirely. Returning early also guarantees we
	// never grow the Map under that configuration.
	if (ttl <= 0) {
		return;
	}
	vaultSecretCache.set(cacheKey(workspaceId, kind), {
		value,
		expiresAt: clock() + ttl,
		isMiss,
	});
};

/**
 * Remove a single (workspaceId, kind) entry from the cache.
 *
 * Called automatically by storeWorkspaceSecret after a successful commit;
 * also exported for callers that rotate secrets out-of-band (e.g. external
 * provider revokes) and need the next read to hit the vault.
 */
export const invalidateWorkspaceSecret = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
): void => {
	if (vaultSecretCache.delete(cacheKey(workspaceId, kind))) {
		cacheStats.invalidations += 1;
	}
};

/**
 * Remove every cached secret for a workspace. Useful when a workspace is
 * suspended / deleted or when bulk-rotating credentials.
 */
export const invalidateAllWorkspaceSecrets = (workspaceId: string): void => {
	const prefix = `${workspaceId}::`;
	for (const key of vaultSecretCache.keys()) {
		if (key.startsWith(prefix)) {
			vaultSecretCache.delete(key);
			cacheStats.invalidations += 1;
		}
	}
};

/**
 * Read-only view of the vault secret cache counters. Intended for lightweight
 * observability (e.g. `/healthz` introspection); do NOT use to gate behavior.
 */
export const getVaultSecretCacheStats = () => ({
	hits: cacheStats.hits,
	misses: cacheStats.misses,
	negativeHits: cacheStats.negativeHits,
	invalidations: cacheStats.invalidations,
	size: vaultSecretCache.size,
});

// ── Test seam (internal; underscore-prefixed) ──────────────────────────────
export const _resetVaultSecretCache = (): void => {
	vaultSecretCache.clear();
	cacheStats.hits = 0;
	cacheStats.misses = 0;
	cacheStats.negativeHits = 0;
	cacheStats.invalidations = 0;
};

export const _getVaultSecretCacheSize = (): number => vaultSecretCache.size;

export const _setVaultSecretCacheClock = (fn: () => number): void => {
	clock = fn;
};

const workspaceSecretNames: Record<WorkspaceSecretKind, string> = {
	"meta-access-token": "Meta access token",
	"meta-verify-token": "Meta verify token",
	"webhook-signing-secret": "Webhook signing secret",
	"openai-api-key": "OpenAI API key",
	"anthropic-api-key": "Anthropic API key",
	"openrouter-api-key": "OpenRouter API key",
	"elevenlabs-api-key": "ElevenLabs API key",
	"groq-api-key": "Groq API key",
	"widget-identity-secret": "Website widget identity signing secret",
};

// ── Supabase RPC availability ──────────────────────────────────────────────
// Reads use the Supabase JS client (service role) via PostgREST RPC.
// This eliminates the need for SUPABASE_DB_URL for the read path.
const hasSupabaseConfig = () =>
	Boolean(
		keys().NEXT_PUBLIC_SUPABASE_URL &&
			(keys().SUPABASE_SECRET_KEY ?? keys().SUPABASE_SERVICE_ROLE_KEY),
	);

// ── Direct DB pool (writes only) ──────────────────────────────────────────
// Writes (storeWorkspaceSecret, updateWorkspaceSecretValidation,
// listWorkspaceSecretBindings) still use pg.Pool + SUPABASE_DB_URL because
// vault.create_secret / vault.update_secret are not callable via PostgREST.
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

// Startup observability: log once in production when vault read path is available.
if (process.env.NODE_ENV === "production") {
	if (hasSupabaseConfig()) {
		console.info(
			"[vault-store] Supabase RPC read path available (SUPABASE_URL + service role key). " +
				"SUPABASE_DB_URL is only required for vault writes.",
		);
	} else if (isSelfHosted()) {
		console.info(
			"[vault-store] Self-hosted mode: Supabase config not set. " +
				"Secret reads will use environment variable fallbacks.",
		);
	} else {
		console.warn(
			"[vault-store] Neither SUPABASE_URL/service key nor SUPABASE_DB_URL configured. " +
				"Workspace secret reads will fail unless SELF_HOSTED=true.",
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
		// BORD-693: drop any cached value for this (workspaceId, kind) so
		// the next reader hits the vault and observes the rotated secret.
		// Runs AFTER commit so a failed write never poisons the cache.
		invalidateWorkspaceSecret(input.workspaceId, input.kind);
	} catch (error) {
		await client.query("rollback");
		throw error;
	} finally {
		client.release();
	}
};

/**
 * Read a decrypted vault secret for a workspace via Supabase RPC.
 *
 * Uses the service-role Supabase JS client to call the public schema wrapper
 * `public.sb_read_workspace_secret` (a SECURITY DEFINER function that delegates
 * to `app_private.read_workspace_secret`). This eliminates the need for
 * SUPABASE_DB_URL on the read path.
 */
export const readWorkspaceSecret = async (input: {
	readonly workspaceId: string;
	readonly kind: WorkspaceSecretKind;
	readonly fallbackValue?: string;
	/**
	 * When true, return undefined (or the fallbackValue) instead of throwing
	 * `vault_secret_missing` when the vault has no entry for this kind. Intended
	 * for validation / overview paths where "not configured yet" is a valid state.
	 * Send-paths (outbox, messages, broadcast, media, templates, interactive)
	 * must leave this false to continue failing loudly on missing tokens.
	 */
	readonly allowMissing?: boolean;
}): Promise<string | undefined> => {
	const cached = getCachedSecret(input.workspaceId, input.kind);
	if (cached) {
		if (cached.isMiss) {
			cacheStats.negativeHits += 1;
		} else {
			cacheStats.hits += 1;
		}
		return cached.value;
	}
	cacheStats.misses += 1;

	if (!hasSupabaseConfig()) {
		if (isSelfHosted()) {
			const value = input.fallbackValue?.trim() ?? undefined;
			setCachedSecret(input.workspaceId, input.kind, value, true);
			return value;
		}
		if (input.allowMissing) {
			const value = input.fallbackValue?.trim() ?? undefined;
			setCachedSecret(input.workspaceId, input.kind, value, true);
			return value;
		}
		throw new Error(
			`vault_unavailable: Cannot resolve workspace secret "${input.kind}" ` +
				`— SUPABASE_URL and service role key are not configured. ` +
				`Set SELF_HOSTED=true to enable env-var fallback, ` +
				`or configure NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY.`,
		);
	}

	try {
		const admin = createAdminClient();
		// Cast needed until types.generated.ts is regenerated to include the new
		// public schema wrapper functions (sb_read_workspace_secret, etc.).
		const rpc = admin.rpc.bind(admin) as (
			fn: string,
			args: Record<string, unknown>,
		) => ReturnType<typeof admin.rpc>;
		const { data, error } = await rpc("sb_read_workspace_secret", {
			p_workspace_id: input.workspaceId,
			p_secret_kind: input.kind,
		});

		if (error) {
			throw new Error(`rpc_error: ${error.message}`);
		}

		const vaultSecret = (data as string | null | undefined)?.trim();
		if (vaultSecret) {
			setCachedSecret(input.workspaceId, input.kind, vaultSecret, false);
			return vaultSecret;
		}

		if (isSelfHosted()) {
			const value = input.fallbackValue?.trim() ?? undefined;
			setCachedSecret(input.workspaceId, input.kind, value, true);
			return value;
		}
		if (input.allowMissing) {
			const value = input.fallbackValue?.trim() ?? undefined;
			setCachedSecret(input.workspaceId, input.kind, value, true);
			return value;
		}
		throw new Error(
			`vault_secret_missing: No vault entry for "${input.kind}" in workspace ${input.workspaceId}. ` +
				`Set SELF_HOSTED=true to enable env-var fallback, or store the secret via the workspace settings UI.`,
		);
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("vault_")) {
			if (
				input.allowMissing &&
				error.message.startsWith("vault_secret_missing")
			) {
				const value = input.fallbackValue?.trim() ?? undefined;
				setCachedSecret(input.workspaceId, input.kind, value, true);
				return value;
			}
			// Errors are intentionally NOT cached — every failed read must
			// re-attempt so the next call sees a fresh result after the
			// underlying issue (RPC outage, missing secret) is fixed.
			throw error;
		}
		if (isSelfHosted()) {
			const value = input.fallbackValue?.trim() ?? undefined;
			setCachedSecret(input.workspaceId, input.kind, value, true);
			return value;
		}
		if (input.allowMissing) {
			const value = input.fallbackValue?.trim() ?? undefined;
			setCachedSecret(input.workspaceId, input.kind, value, true);
			return value;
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
 *
 * Uses Supabase RPC (public.sb_resolve_workspace_by_verify_token) instead of
 * a direct pg connection, eliminating the SUPABASE_DB_URL requirement.
 */
export const resolveWorkspaceByVerifyToken = async (
	verifyToken: string,
): Promise<string | undefined> => {
	if (!verifyToken || !hasSupabaseConfig()) {
		return undefined;
	}

	try {
		const admin = createAdminClient();
		// Cast needed until types.generated.ts is regenerated to include the new
		// public schema wrapper functions (sb_read_workspace_secret, etc.).
		const rpc = admin.rpc.bind(admin) as (
			fn: string,
			args: Record<string, unknown>,
		) => ReturnType<typeof admin.rpc>;
		const { data, error } = await rpc("sb_resolve_workspace_by_verify_token", {
			p_verify_token: verifyToken,
		});

		if (error) {
			return undefined;
		}

		return (data as string | null | undefined) ?? undefined;
	} catch {
		return undefined;
	}
};
