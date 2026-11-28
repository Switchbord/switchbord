import { createHash, randomInt, randomUUID } from "node:crypto";
import type {
	CredentialValidationStatus,
	WorkspaceSecretKind,
} from "@repo/domain";
import { Pool } from "pg";
import { keys } from "../keys";
import { createAdminClient } from "./admin-client";
import { isSingleTenantSelfHosted } from "./deployment-mode";
import { getKmsTenantSecretStore, resolveVaultBackend } from "./tenant-secrets";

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
// Cache is structured as a nested Map<workspaceId, Map<kind, CachedSecret>>
// so cross-tenant leakage is structurally impossible and there is no
// delimiter invariant to defend. Errors are NEVER cached. Negative entries
// (allowMissing fallbacks, self-hosted-no-supabase fallbacks) use a much
// shorter TTL so rotation/configuration changes still propagate quickly.
//
// Concurrency model:
//   - Singleflight: an in-flight Promise is shared across all concurrent
//     readers for the same key (eliminates RPC thundering herd on cold cache).
//   - Generation counter: invalidateWorkspaceSecret bumps a per-key counter
//     BEFORE deleting the cache entry. Readers capture the generation at
//     the start of the miss path; if it changes mid-RPC, the post-RPC
//     setCachedSecret call is skipped so the caller still gets the value
//     they fetched but no stale entry is written.
//
// Size & TTL bounds (defensive against operator misconfig):
//   - VAULT_SECRET_CACHE_TTL_MS: 60_000ms default, clamped to 600_000ms max.
//   - VAULT_SECRET_CACHE_NEG_TTL_MS: 5_000ms default, clamped to 60_000ms max.
//   - VAULT_SECRET_CACHE_MAX_ENTRIES: 10_000 default; oldest entry evicted
//     on overflow (Map preserves insertion order).
//
// Secret rotation invalidates explicitly via storeWorkspaceSecret's post-commit
// hook (see below) and via the exported invalidate* helpers for callers that
// know they have rotated a secret out-of-band.

type CachedSecret = {
	readonly value: string | undefined;
	readonly expiresAt: number;
	readonly isMiss: boolean;
};

// Nested map keyed by (workspaceId, kind). Eliminates the delimiter
// invariant that a flat string-key cache would impose.
const vaultSecretCache = new Map<
	string,
	Map<WorkspaceSecretKind, CachedSecret>
>();
const cacheGenerations = new Map<string, Map<WorkspaceSecretKind, number>>();
const inFlightReads = new Map<
	string,
	Map<WorkspaceSecretKind, Promise<string | undefined>>
>();

// ── Generic nested-map helpers ─────────────────────────────────────────────
const nestedGet = <V>(
	outer: Map<string, Map<WorkspaceSecretKind, V>>,
	workspaceId: string,
	kind: WorkspaceSecretKind,
): V | undefined => outer.get(workspaceId)?.get(kind);

const nestedSet = <V>(
	outer: Map<string, Map<WorkspaceSecretKind, V>>,
	workspaceId: string,
	kind: WorkspaceSecretKind,
	value: V,
): void => {
	let inner = outer.get(workspaceId);
	if (!inner) {
		inner = new Map<WorkspaceSecretKind, V>();
		outer.set(workspaceId, inner);
	}
	inner.set(kind, value);
};

const nestedDelete = <V>(
	outer: Map<string, Map<WorkspaceSecretKind, V>>,
	workspaceId: string,
	kind: WorkspaceSecretKind,
): boolean => {
	const inner = outer.get(workspaceId);
	if (!inner) {
		return false;
	}
	const had = inner.delete(kind);
	if (inner.size === 0) {
		outer.delete(workspaceId);
	}
	return had;
};

const countNestedEntries = <V>(
	outer: Map<string, Map<WorkspaceSecretKind, V>>,
): number => {
	let total = 0;
	for (const inner of outer.values()) {
		total += inner.size;
	}
	return total;
};

const firstNestedKey = <V>(
	outer: Map<string, Map<WorkspaceSecretKind, V>>,
): { workspaceId: string; kind: WorkspaceSecretKind } | undefined => {
	for (const [workspaceId, inner] of outer) {
		const firstKind = inner.keys().next();
		if (!firstKind.done) {
			return { workspaceId, kind: firstKind.value };
		}
	}
	return undefined;
};

// ── TTL / size config (resolved once, mutable via test seam) ───────────────
const POSITIVE_TTL_DEFAULT_MS = 60_000;
const POSITIVE_TTL_MAX_MS = 600_000;
const NEGATIVE_TTL_DEFAULT_MS = 5_000;
const NEGATIVE_TTL_MAX_MS = 60_000;
const MAX_ENTRIES_DEFAULT = 10_000;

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

const clampTtl = (requested: number, max: number, label: string): number => {
	if (requested > max) {
		console.warn(
			`[vault-store] ${label} (${requested}ms) exceeds ceiling (${max}ms); clamping. ` +
				`Adjust the env var to a value at or below the ceiling to silence this warning.`,
		);
		return max;
	}
	return requested;
};

const resolveTtlConfigFromEnv = (): {
	positive: number;
	negative: number;
	maxEntries: number;
} => {
	const positiveRaw = parsePositiveFinite(
		process.env.VAULT_SECRET_CACHE_TTL_MS,
		POSITIVE_TTL_DEFAULT_MS,
	);
	const negativeRaw = parsePositiveFinite(
		process.env.VAULT_SECRET_CACHE_NEG_TTL_MS,
		NEGATIVE_TTL_DEFAULT_MS,
	);
	const maxEntriesRaw = parsePositiveFinite(
		process.env.VAULT_SECRET_CACHE_MAX_ENTRIES,
		MAX_ENTRIES_DEFAULT,
	);
	return {
		positive: clampTtl(
			positiveRaw,
			POSITIVE_TTL_MAX_MS,
			"VAULT_SECRET_CACHE_TTL_MS",
		),
		negative: clampTtl(
			negativeRaw,
			NEGATIVE_TTL_MAX_MS,
			"VAULT_SECRET_CACHE_NEG_TTL_MS",
		),
		maxEntries: Math.max(1, Math.floor(maxEntriesRaw)),
	};
};

let resolvedConfig = resolveTtlConfigFromEnv();

// Module-mutable clock so tests can advance time deterministically without
// touching real timers or Date.now globally.
let clock: () => number = () => Date.now();

const cacheStats = {
	hits: 0,
	misses: 0,
	negativeHits: 0,
	invalidations: 0,
	evictions: 0,
};

const getCachedSecret = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
): CachedSecret | undefined => {
	const entry = nestedGet(vaultSecretCache, workspaceId, kind);
	if (!entry) {
		return undefined;
	}
	if (entry.expiresAt <= clock()) {
		nestedDelete(vaultSecretCache, workspaceId, kind);
		return undefined;
	}
	return entry;
};

const getCacheGeneration = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
): number => nestedGet(cacheGenerations, workspaceId, kind) ?? 0;

const bumpCacheGeneration = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
): void => {
	const current = getCacheGeneration(workspaceId, kind);
	nestedSet(cacheGenerations, workspaceId, kind, current + 1);
};

// Low-level primitive: always writes (subject to TTL=0 short-circuit and
// the size cap). Use maybeSetCachedSecret from miss paths so the generation
// guard is enforced.
const setCachedSecret = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
	value: string | undefined,
	isMiss: boolean,
): void => {
	const ttl = isMiss ? resolvedConfig.negative : resolvedConfig.positive;
	// TTL=0 disables the cache entirely. Returning early also guarantees we
	// never grow the Map under that configuration.
	if (ttl <= 0) {
		return;
	}
	// Enforce soft size ceiling: when we'd grow past the cap, evict the
	// oldest entry. Map preserves insertion order so the first key is the
	// oldest. We only evict if the entry we're about to add doesn't already
	// exist (in which case the count won't grow).
	const isReplacement = vaultSecretCache.get(workspaceId)?.has(kind) ?? false;
	if (
		!isReplacement &&
		countNestedEntries(vaultSecretCache) >= resolvedConfig.maxEntries
	) {
		const oldest = firstNestedKey(vaultSecretCache);
		if (oldest) {
			nestedDelete(vaultSecretCache, oldest.workspaceId, oldest.kind);
			cacheStats.evictions += 1;
		}
	}
	nestedSet(vaultSecretCache, workspaceId, kind, {
		value,
		expiresAt: clock() + ttl,
		isMiss,
	});
};

// Generation-aware setter: writes only if the captured generation still
// matches the current generation. Used from readWorkspaceSecret's miss
// paths so a concurrent invalidate cannot poison the cache with stale data.
const maybeSetCachedSecret = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
	value: string | undefined,
	isMiss: boolean,
	capturedGeneration: number,
): void => {
	if (getCacheGeneration(workspaceId, kind) !== capturedGeneration) {
		return;
	}
	setCachedSecret(workspaceId, kind, value, isMiss);
};

/**
 * Remove a single (workspaceId, kind) entry from the cache.
 *
 * Called automatically by storeWorkspaceSecret after a successful commit;
 * also exported for callers that rotate secrets out-of-band (e.g. external
 * provider revokes) and need the next read to hit the vault.
 *
 * Bumps the per-key generation BEFORE deleting so an in-flight reader that
 * captured the prior generation will skip its post-RPC setCachedSecret call,
 * preventing a stale-value cache poison.
 */
export const invalidateWorkspaceSecret = (
	workspaceId: string,
	kind: WorkspaceSecretKind,
): void => {
	bumpCacheGeneration(workspaceId, kind);
	if (nestedDelete(vaultSecretCache, workspaceId, kind)) {
		cacheStats.invalidations += 1;
	}
};

/**
 * Remove every cached secret for a workspace. Useful when a workspace is
 * suspended / deleted or when bulk-rotating credentials.
 */
export const invalidateAllWorkspaceSecrets = (workspaceId: string): void => {
	const inner = vaultSecretCache.get(workspaceId);
	if (inner) {
		// Bump every known kind's generation before deleting so any in-flight
		// readers across all kinds for this workspace skip their stale set.
		for (const kind of inner.keys()) {
			bumpCacheGeneration(workspaceId, kind);
		}
		cacheStats.invalidations += inner.size;
		vaultSecretCache.delete(workspaceId);
	}
	// Also bump generations for any kind that has an in-flight read but no
	// cache entry yet (i.e. cold-cache reader in the singleflight slot).
	const pending = inFlightReads.get(workspaceId);
	if (pending) {
		for (const kind of pending.keys()) {
			bumpCacheGeneration(workspaceId, kind);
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
	evictions: cacheStats.evictions,
	size: countNestedEntries(vaultSecretCache),
});

// ── Test seam (internal; underscore-prefixed) ──────────────────────────────
export const _resetVaultSecretCache = (): void => {
	vaultSecretCache.clear();
	cacheGenerations.clear();
	inFlightReads.clear();
	cacheStats.hits = 0;
	cacheStats.misses = 0;
	cacheStats.negativeHits = 0;
	cacheStats.invalidations = 0;
	cacheStats.evictions = 0;
};

export const _getVaultSecretCacheSize = (): number =>
	countNestedEntries(vaultSecretCache);

export const _setVaultSecretCacheClock = (fn: () => number): void => {
	clock = fn;
};

/**
 * Override the resolved TTLs. Applies the same clamp + warn behaviour as
 * the env-var-based resolution so tests can assert clamp warns fire.
 */
export const _setVaultSecretCacheTtls = (
	positive: number,
	negative: number,
): void => {
	resolvedConfig = {
		positive: clampTtl(positive, POSITIVE_TTL_MAX_MS, "positive TTL"),
		negative: clampTtl(negative, NEGATIVE_TTL_MAX_MS, "negative TTL"),
		maxEntries: resolvedConfig.maxEntries,
	};
};

export const _setVaultSecretCacheMaxEntries = (n: number): void => {
	resolvedConfig = {
		positive: resolvedConfig.positive,
		negative: resolvedConfig.negative,
		maxEntries: Math.max(1, Math.floor(n)),
	};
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
	"gb-agent-tool-surface-token": "GB agent tool surface token",
	"wildix-wms-token": "Wildix WMS click-to-call token",
	"widget-identity-secret": "Website widget identity signing secret",
	"meta-ads-token": "Meta Marketing API ads token",
	"meta-phone-pin": "Meta Embedded Signup phone PIN",
	"meta-access-token-2": "Meta access token (WABA slot 2)",
	"meta-access-token-3": "Meta access token (WABA slot 3)",
	"meta-access-token-4": "Meta access token (WABA slot 4)",
	"meta-access-token-5": "Meta access token (WABA slot 5)",
	"meta-access-token-6": "Meta access token (WABA slot 6)",
	"meta-access-token-7": "Meta access token (WABA slot 7)",
	"meta-access-token-8": "Meta access token (WABA slot 8)",
};

// ── Supabase RPC availability ──────────────────────────────────────────────
// Reads use the Supabase JS client (service role) via PostgREST RPC.
// This eliminates the need for SUPABASE_DB_URL for the read path.
const hasSupabaseConfig = () =>
	Boolean(
		keys().NEXT_PUBLIC_SUPABASE_URL &&
			(keys().SUPABASE_SECRET_KEY ?? keys().SUPABASE_SERVICE_ROLE_KEY),
	);

// Direct SQL for writes, binding metadata and authoritative versioned reads.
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
				"Versioned Vault discovery reads require SUPABASE_DB_URL.",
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

export const maskSecret = (secret: string) => {
	const trimmed = secret.trim();

	if (trimmed.length <= 4) {
		return "••••";
	}

	return `••••${trimmed.slice(-4)}`;
};

const WORKSPACE_PHONE_PIN_KIND =
	"meta-phone-pin" as const satisfies WorkspaceSecretKind;
const maskWorkspaceSecret = (kind: WorkspaceSecretKind, secret: string) =>
	kind === WORKSPACE_PHONE_PIN_KIND ? "••••" : maskSecret(secret);

const toBinding = (row: SecretBindingRow): WorkspaceSecretBinding => ({
	kind: row.secret_kind,
	maskedHint:
		row.secret_kind === WORKSPACE_PHONE_PIN_KIND
			? "••••"
			: (row.masked_hint ?? undefined),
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
	if (resolveVaultBackend() === "kms") {
		return listWorkspaceSecretBindingsFromKms(workspaceId);
	}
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

type SecretWrite = {
	readonly workspaceId: string;
	readonly actorUserId?: string;
	readonly kind: WorkspaceSecretKind;
	readonly secret: string;
};

// Use the Vault row, not binding validation/rotation timestamps. Framing the
// fields and extracting the epoch in Postgres preserves microseconds across
// session time zones. Neither ciphertext nor description leaves the database.
const vaultRevisionSql = `encode(sha256(convert_to(jsonb_build_array(
	s.id, s.secret, s.description, extract(epoch from s.updated_at)
)::text, 'UTF8')), 'hex')`;

export const storeWorkspaceSecret = async (
	input: SecretWrite,
): Promise<void> => {
	await writeWorkspaceSecret(input, false);
};

export const storeDiscoveryTokenWithRevision = async (
	input: Omit<SecretWrite, "kind">,
): Promise<string> => {
	try {
		const revision = await writeWorkspaceSecret(
			{ ...input, kind: "meta-access-token" },
			true,
		);
		if (!revision) throw new Error("vault_write_error");
		return revision;
	} catch {
		// Driver errors (including failed constraints) may contain row data.
		throw new Error("vault_write_error");
	}
};

const writeWorkspaceSecret = async (input: SecretWrite, paired: boolean) => {
	const secret = input.secret.trim();
	if (!secret) throw new Error("secret_value_required");
	const maskedHint = maskWorkspaceSecret(input.kind, secret);
	let revision: string | undefined;
	if (resolveVaultBackend() === "kms") {
		const store = getKmsTenantSecretStore();
		const args = { ...input, secret, maskedHint };
		if (paired) revision = await store.storeWithRevision(args);
		else await store.store(args);
	} else {
		revision = await writeVaultSecret({ ...input, secret }, maskedHint, paired);
	}
	// Both backends have committed. Never invalidate on rollback.
	invalidateWorkspaceSecret(input.workspaceId, input.kind);
	return revision;
};

const writeVaultSecret = async (
	input: SecretWrite,
	maskedHint: string,
	paired: boolean,
) => {
	const { secret } = input;
	const client = await getPool().connect();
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

		const vaultName = secretVaultName(input.workspaceId, input.kind);
		const label = describeSecret(input.workspaceId, input.kind);
		// Every discovery-secret write gets a new marker, including ordinary
		// token rotations. Older writers replace the marker with the plain label.
		const description =
			input.kind === "meta-access-token" ||
			input.kind === "webhook-signing-secret"
				? `${label} ${randomUUID()}`
				: label;
		let vaultSecretId: string;

		if (existing.rowCount === 0) {
			const created = await client.query<{ readonly create_secret: string }>(
				`
					select vault.create_secret($1::text, $2::text, $3::text)
				`,
				[secret, vaultName, description],
			);
			if (!created.rows[0]?.create_secret) {
				throw new Error("vault_secret_create_failed");
			}
			vaultSecretId = created.rows[0].create_secret;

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
			vaultSecretId = existing.rows[0].vault_secret_id;
			await client.query(
				`
					select vault.update_secret($1::uuid, $2::text, $3::text, $4::text)
				`,
				[vaultSecretId, secret, vaultName, description],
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

		let revision: string | undefined;
		if (paired) {
			// This connection still holds the write locks. Check our marker too:
			// vault.update_secret returns void, even for a missing target.
			const result = await client.query<{ revision: string }>(
				`select ${vaultRevisionSql} as revision from vault.decrypted_secrets s
				 where s.id = $1::uuid and s.description = $2`,
				[vaultSecretId, description],
			);
			revision = result.rows[0]?.revision;
			if (!revision) throw new Error("vault_write_error");
		}
		await client.query("commit");
		return revision;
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

	// Singleflight: if another caller is already resolving this exact key,
	// piggyback on their in-flight promise instead of issuing a duplicate RPC.
	const existingInFlight = nestedGet(
		inFlightReads,
		input.workspaceId,
		input.kind,
	);
	if (existingInFlight) {
		return existingInFlight;
	}

	// Capture the cache generation BEFORE issuing any RPC / fallback. If
	// invalidateWorkspaceSecret bumps the generation while we're in flight,
	// maybeSetCachedSecret will detect the mismatch and skip the cache write
	// so the caller still receives the freshly-fetched value but no stale
	// entry is left behind for the next reader.
	const capturedGeneration = getCacheGeneration(input.workspaceId, input.kind);

	const inFlight = doReadWorkspaceSecret(input, capturedGeneration).finally(
		() => {
			nestedDelete(inFlightReads, input.workspaceId, input.kind);
		},
	);
	nestedSet(inFlightReads, input.workspaceId, input.kind, inFlight);
	return inFlight;
};

const doReadWorkspaceSecret = async (
	input: {
		readonly workspaceId: string;
		readonly kind: WorkspaceSecretKind;
		readonly fallbackValue?: string;
		readonly allowMissing?: boolean;
	},
	capturedGeneration: number,
): Promise<string | undefined> => {
	if (resolveVaultBackend() === "kms") {
		return doReadWorkspaceSecretFromKms(input, capturedGeneration);
	}
	if (!hasSupabaseConfig()) {
		if (isSelfHosted()) {
			const value = input.fallbackValue?.trim() ?? undefined;
			maybeSetCachedSecret(
				input.workspaceId,
				input.kind,
				value,
				true,
				capturedGeneration,
			);
			return value;
		}
		if (input.allowMissing) {
			const value = input.fallbackValue?.trim() ?? undefined;
			maybeSetCachedSecret(
				input.workspaceId,
				input.kind,
				value,
				true,
				capturedGeneration,
			);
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
			// BORD-693 follow-up: the `vault_` prefix is what the outer catch
			// uses to decide whether to surface vs. fall through to the
			// allowMissing / isSelfHosted fallbacks. Use vault_rpc_error so
			// transient RPC failures are NEVER silently cached as "missing".
			throw new Error(`vault_rpc_error: ${error.message}`);
		}

		const vaultSecret = (data as string | null | undefined)?.trim();
		if (vaultSecret) {
			maybeSetCachedSecret(
				input.workspaceId,
				input.kind,
				vaultSecret,
				false,
				capturedGeneration,
			);
			return vaultSecret;
		}

		if (await isSingleTenantSelfHosted(undefined, input.workspaceId)) {
			const value = input.fallbackValue?.trim() ?? undefined;
			maybeSetCachedSecret(
				input.workspaceId,
				input.kind,
				value,
				true,
				capturedGeneration,
			);
			return value;
		}
		if (input.allowMissing) {
			const value = input.fallbackValue?.trim() ?? undefined;
			maybeSetCachedSecret(
				input.workspaceId,
				input.kind,
				value,
				true,
				capturedGeneration,
			);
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
				maybeSetCachedSecret(
					input.workspaceId,
					input.kind,
					value,
					true,
					capturedGeneration,
				);
				return value;
			}
			// Errors are intentionally NOT cached — every failed read must
			// re-attempt so the next call sees a fresh result after the
			// underlying issue (RPC outage, missing secret) is fixed.
			throw error;
		}
		if (await isSingleTenantSelfHosted(undefined, input.workspaceId)) {
			const value = input.fallbackValue?.trim() ?? undefined;
			maybeSetCachedSecret(
				input.workspaceId,
				input.kind,
				value,
				true,
				capturedGeneration,
			);
			return value;
		}
		if (input.allowMissing) {
			const value = input.fallbackValue?.trim() ?? undefined;
			maybeSetCachedSecret(
				input.workspaceId,
				input.kind,
				value,
				true,
				capturedGeneration,
			);
			return value;
		}
		throw new Error(
			`vault_read_error: Failed to read "${input.kind}" from vault for workspace ${input.workspaceId}. ` +
				`Set SELF_HOSTED=true to enable env-var fallback.`,
		);
	}
};

const SIX_DIGIT_PIN = /^\d{6}$/;

/** Stored values only: never consume the legacy read cache or env fallback. */
export const readStoredWorkspaceSecret = async (input: {
	readonly workspaceId: string;
	readonly kind: WorkspaceSecretKind;
}): Promise<string | undefined> => {
	if (!hasSupabaseConfig()) {
		if (isSelfHosted()) return undefined;
		throw new Error("vault_unavailable");
	}
	if (resolveVaultBackend() === "kms") {
		return (await getKmsTenantSecretStore().read(input))?.trim() || undefined;
	}
	const admin = createAdminClient();
	const rpc = admin.rpc.bind(admin) as (
		fn: string,
		args: Record<string, unknown>,
	) => ReturnType<typeof admin.rpc>;
	const { data, error } = await rpc("sb_read_workspace_secret", {
		p_workspace_id: input.workspaceId,
		p_secret_kind: input.kind,
	});
	if (error) throw new Error("vault_read_error");
	return (data as string | null)?.trim() || undefined;
};

export const readDiscoverySecretWithRevision = async (
	workspaceId: string,
	kind: "meta-access-token" | "webhook-signing-secret",
): Promise<{ secret: string; revision?: string } | undefined> => {
	if (resolveVaultBackend() === "kms") {
		if (!hasSupabaseConfig()) {
			if (isSelfHosted()) return undefined;
			throw new Error("vault_unavailable");
		}
		return getKmsTenantSecretStore().readWithRevision({ workspaceId, kind });
	}
	if (!hasDatabaseUrl()) {
		if (kind !== "meta-access-token") return undefined;
		const secret = await readStoredWorkspaceSecret({ workspaceId, kind });
		return secret ? { secret } : undefined;
	}
	try {
		// One statement snapshot. LEFT JOIN keeps a dangling binding distinct
		// from an unconfigured secret; a broken SQL path must not fall back to RPC.
		const { rows } = await getPool().query<{
			secret: string | null;
			revision: string;
		}>(
			`select s.decrypted_secret as secret, ${vaultRevisionSql} as revision
			 from app_private.workspace_secret_bindings b
			 left join vault.decrypted_secrets s on s.id = b.vault_secret_id
			 where b.workspace_id = $1 and b.secret_kind = $2`,
			[workspaceId, kind],
		);
		const row = rows[0];
		if (!row) return undefined;
		const secret = row.secret?.trim();
		if (!secret || !row.revision) throw new Error("vault_read_error");
		return { secret, revision: row.revision };
	} catch {
		throw new Error("vault_read_error");
	}
};

const phonePinClaimId = (workspaceId: string) => {
	const digest = createHash("sha256")
		.update(`switchbord:workspace-phone-pin-init:${workspaceId}`)
		.digest("hex");
	// The bigint identity emits positive IDs. Reserved IDs are negative and
	// within JS's exact integer range. A hash collision fails closed: a loser
	// cannot release the claim and only reads its own workspace secret.
	return -(Number.parseInt(digest.slice(0, 13), 16) + 1);
};

/**
 * A unique server-owned audit row serializes PIN initialization across app
 * processes and both vault backends. A stale miss cannot cause rotation: the
 * winner rechecks the stored value after acquiring the claim. Release only
 * before an attempted write, or after authoritative readback. An ambiguous
 * write keeps the claim and fails closed until the stored PIN is readable;
 * if no PIN ever materializes, this requires controlled operator recovery.
 */
export const resolveOrCreateWorkspacePhonePin = async (input: {
	readonly workspaceId: string;
	readonly actorUserId?: string;
}): Promise<{ readonly pin: string; readonly created: boolean }> => {
	const lookup = {
		workspaceId: input.workspaceId,
		kind: WORKSPACE_PHONE_PIN_KIND,
	};
	const readPin = async () => {
		const value = await readStoredWorkspaceSecret(lookup);
		return value && SIX_DIGIT_PIN.test(value) ? value : undefined;
	};
	const existing = await readPin();
	if (existing) return { pin: existing, created: false };

	const id = phonePinClaimId(input.workspaceId);
	const admin = createAdminClient();
	const claimed = await admin.from("audit_logs").insert({
		id,
		workspace_id: input.workspaceId,
		actor_user_id: input.actorUserId ?? null,
		actor_type: "operator",
		action: "workspace_phone_pin_initializing",
		entity_type: "workspace",
		entity_id: input.workspaceId,
	});
	if (claimed.error) {
		if (claimed.error.code === "23505") {
			const pin = await readPin();
			if (pin) return { pin, created: false };
		}
		throw new Error("meta_phone_pin_unavailable");
	}

	let safeToRelease = true;
	try {
		const winnerObserved = await readPin();
		if (winnerObserved) return { pin: winnerObserved, created: false };
		const secret = randomInt(0, 1_000_000).toString().padStart(6, "0");
		safeToRelease = false;
		await storeWorkspaceSecret({
			...lookup,
			actorUserId: input.actorUserId,
			secret,
		});
		const pin = await readPin();
		if (!pin) throw new Error("meta_phone_pin_unavailable");
		safeToRelease = true;
		return { pin, created: true };
	} finally {
		if (safeToRelease) {
			try {
				await admin
					.from("audit_logs")
					.delete()
					.eq("id", id)
					.eq("workspace_id", input.workspaceId);
			} catch {
				// An already verified PIN is usable even if the reservation remains.
			}
		}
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
	if (resolveVaultBackend() === "kms") {
		return updateWorkspaceSecretValidationInKms(input);
	}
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
	if (resolveVaultBackend() === "kms") {
		return resolveWorkspaceByVerifyTokenFromKms(verifyToken);
	}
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

// ── VAULT_BACKEND=kms (BORD-1113, C4) ─────────────────────────────────────
// Same contract as the Vault path above: the cache, negative cache,
// singleflight and generation guard in readWorkspaceSecret wrap this backend
// unchanged, `vault_*` errors are surfaced and never cached, missing secrets
// follow the SELF_HOSTED / allowMissing fallbacks. Every database access is a
// service-role RPC (tenant-secrets/kms-store.ts): no pg.Pool, no
// SUPABASE_DB_URL, so it also works with DB_BACKEND=bridge on Aurora.
const doReadWorkspaceSecretFromKms = async (
	input: {
		readonly workspaceId: string;
		readonly kind: WorkspaceSecretKind;
		readonly fallbackValue?: string;
		readonly allowMissing?: boolean;
	},
	capturedGeneration: number,
): Promise<string | undefined> => {
	const fallback = (): string | undefined => {
		const value = input.fallbackValue?.trim() ?? undefined;
		maybeSetCachedSecret(
			input.workspaceId,
			input.kind,
			value,
			true,
			capturedGeneration,
		);
		return value;
	};
	if (!hasSupabaseConfig()) {
		if (isSelfHosted() || input.allowMissing) {
			return fallback();
		}
		throw new Error(
			`vault_unavailable: Cannot resolve workspace secret "${input.kind}" ` +
				`— SUPABASE_URL and service role key are not configured. ` +
				`Set SELF_HOSTED=true to enable env-var fallback, ` +
				`or configure NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY.`,
		);
	}
	let secret: string | undefined;
	try {
		secret = await getKmsTenantSecretStore().read({
			workspaceId: input.workspaceId,
			kind: input.kind,
		});
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("vault_")) {
			throw error;
		}
		if (
			input.allowMissing ||
			(await isSingleTenantSelfHosted(undefined, input.workspaceId))
		) {
			return fallback();
		}
		throw new Error(
			`vault_read_error: Failed to read "${input.kind}" from vault for workspace ${input.workspaceId}. ` +
				`Set SELF_HOSTED=true to enable env-var fallback.`,
		);
	}
	if (secret) {
		maybeSetCachedSecret(
			input.workspaceId,
			input.kind,
			secret,
			false,
			capturedGeneration,
		);
		return secret;
	}
	if (
		input.allowMissing ||
		(await isSingleTenantSelfHosted(undefined, input.workspaceId))
	) {
		return fallback();
	}
	throw new Error(
		`vault_secret_missing: No vault entry for "${input.kind}" in workspace ${input.workspaceId}. ` +
			`Set SELF_HOSTED=true to enable env-var fallback, or store the secret via the workspace settings UI.`,
	);
};

const listWorkspaceSecretBindingsFromKms = async (
	workspaceId: string,
): Promise<readonly WorkspaceSecretBinding[]> => {
	if (!hasSupabaseConfig()) {
		return [];
	}
	try {
		const rows = await getKmsTenantSecretStore().listBindings(workspaceId);
		return rows.map(toBinding);
	} catch {
		return [];
	}
};

const updateWorkspaceSecretValidationInKms = async (input: {
	readonly workspaceId: string;
	readonly kind: WorkspaceSecretKind;
	readonly lastErrorCode?: string;
	readonly validationStatus: CredentialValidationStatus;
	readonly errorMessage?: string;
	readonly validationDetails?: ValidationDetails;
}) => {
	if (!hasSupabaseConfig()) {
		return;
	}
	try {
		await getKmsTenantSecretStore().updateValidation(input);
	} catch {
		return;
	}
};

const resolveWorkspaceByVerifyTokenFromKms = async (
	verifyToken: string,
): Promise<string | undefined> => {
	if (!verifyToken || !hasSupabaseConfig()) {
		return undefined;
	}
	try {
		return await getKmsTenantSecretStore().resolveWorkspaceByVerifyToken(
			verifyToken,
		);
	} catch {
		return undefined;
	}
};
