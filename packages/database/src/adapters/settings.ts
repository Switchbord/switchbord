import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ApiKey, ApiKeyCreateResult, ApiKeyScope } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { writeAuditLogInSupabase } from "./messages";
import { nowIso } from "./shared";

// ─── SETTINGS domain ───

export const generateApiKey = (): string => {
	const randomPart = randomBytes(16).toString("hex"); // 32 hex chars
	return `sk_live_${randomPart}`;
};

export const hashApiKey = (fullKey: string): string =>
	createHash("sha256").update(fullKey).digest("hex");

export interface ApiKeyRow {
	id: string;
	workspace_id: string;
	name: string;
	key_prefix: string;
	key_hash: string;
	scope: string;
	last_used_at: string | null;
	expires_at: string | null;
	revoked_at: string | null;
	created_at: string;
	created_by: string;
}

export const mapApiKeyRow = (row: ApiKeyRow): ApiKey => ({
	id: row.id,
	workspaceId: row.workspace_id,
	name: row.name,
	keyPrefix: row.key_prefix,
	scope: row.scope as ApiKeyScope,
	lastUsedAt: row.last_used_at ?? undefined,
	expiresAt: row.expires_at ?? undefined,
	revokedAt: row.revoked_at ?? undefined,
	createdAt: row.created_at,
	createdBy: row.created_by,
});

export const apiKeysTable = (admin: SupabaseClient<Database>) =>
	admin.from("api_keys");

export const createApiKeyInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly name: string;
		readonly scope: ApiKeyScope;
		readonly createdBy: string;
		readonly expiresAt?: string;
	},
): Promise<ApiKeyCreateResult> => {
	const fullKey = generateApiKey();
	const keyHash = hashApiKey(fullKey);
	const keyPrefix = fullKey.slice(0, 16); // "sk_live_" + first 8 hex chars

	const { data, error } = await apiKeysTable(admin)
		.insert({
			workspace_id: input.workspaceId,
			name: input.name,
			key_prefix: keyPrefix,
			key_hash: keyHash,
			scope: input.scope,
			created_by: input.createdBy,
			expires_at: input.expiresAt ?? null,
		})
		.select()
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to create API key: ${(error as Error | null)?.message ?? "unknown"}`,
		);
	}

	// BORD-158: Audit log for API key creation
	await writeAuditLogInSupabase(admin, {
		workspaceId: input.workspaceId,
		actorId: input.createdBy,
		action: "api_key.create",
		resourceType: "api_key",
		resourceId: (data as ApiKeyRow).id,
		details: {
			name: input.name,
			scope: input.scope,
		},
	});

	return {
		key: mapApiKeyRow(data as ApiKeyRow),
		fullKey,
	};
};

export const listApiKeysFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<ApiKey[]> => {
	const { data, error } = await apiKeysTable(admin)
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });

	if (error) {
		throw new Error(`Failed to list API keys: ${(error as Error).message}`);
	}

	return ((data ?? []) as ApiKeyRow[]).map(mapApiKeyRow);
};

export const revokeApiKeyInSupabase = async (
	admin: SupabaseClient<Database>,
	keyId: string,
	workspaceId: string,
): Promise<ApiKey> => {
	const { data, error } = await apiKeysTable(admin)
		.update({ revoked_at: nowIso() })
		.eq("id", keyId)
		.eq("workspace_id", workspaceId)
		.select()
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to revoke API key: ${(error as Error | null)?.message ?? "not found"}`,
		);
	}

	// BORD-158: Audit log for API key revocation
	await writeAuditLogInSupabase(admin, {
		workspaceId,
		action: "api_key.revoke",
		resourceType: "api_key",
		resourceId: keyId,
		details: {
			keyPrefix: (data as ApiKeyRow).key_prefix,
		},
	});

	return mapApiKeyRow(data as ApiKeyRow);
};

export const deleteApiKeyFromSupabase = async (
	admin: SupabaseClient<Database>,
	keyId: string,
	workspaceId: string,
): Promise<void> => {
	const { error } = await apiKeysTable(admin)
		.delete()
		.eq("id", keyId)
		.eq("workspace_id", workspaceId);

	if (error) {
		throw new Error(`Failed to delete API key: ${(error as Error).message}`);
	}
};

export const validateApiKeyInSupabase = async (
	admin: SupabaseClient<Database>,
	fullKey: string,
): Promise<ApiKey | null> => {
	const keyPrefix = fullKey.slice(0, 16); // "sk_live_" + first 8 hex chars
	const keyHash = hashApiKey(fullKey);

	// Timing-safe lookup: query by key_prefix first (narrow result set),
	// then verify the full hash with timingSafeEqual in application code.
	// This prevents timing attacks that could leak the key hash through
	// response-time analysis on the DB equality check.
	const { data, error } = await apiKeysTable(admin)
		.select("*")
		.eq("key_prefix", keyPrefix);

	if (error || !data || data.length === 0) {
		return null;
	}

	// Exactly one row should match a given key_prefix; if multiple rows
	// are returned (shouldn't happen in practice), check all of them.
	const row = data.find((r: ApiKeyRow) => {
		const a = Buffer.from(keyHash, "utf8");
		const b = Buffer.from(r.key_hash, "utf8");
		// Buffers must be equal length for timingSafeEqual
		if (a.length !== b.length) return false;
		return timingSafeEqual(a, b);
	}) as ApiKeyRow | undefined;

	if (!row) {
		return null;
	}

	// Check if revoked
	if (row.revoked_at) {
		return null;
	}

	// Check if expired
	if (row.expires_at && new Date(row.expires_at) < new Date()) {
		return null;
	}

	recordApiKeyUse(admin, row);

	return mapApiKeyRow(row);
};

/**
 * last_used_at only feeds the "last used" column of the API keys list, so it
 * is written at most once per interval per key: not when the stored value is
 * newer than that, nor when this process already wrote it within the interval
 * (concurrent requests that all read the old value). After a failed write the
 * key waits API_KEY_LAST_USED_RETRY_BACKOFF_MS before the next attempt, so a
 * persistent failure costs one write and one warning per minute, not one per
 * request.
 */
export const API_KEY_LAST_USED_WRITE_INTERVAL_MS = 5 * 60_000;
export const API_KEY_LAST_USED_RETRY_BACKOFF_MS = 60_000;
const API_KEY_LAST_USED_TRACKED_MAX = 1_000;
/** key id -> time (ms) before which this process does not write again. */
const apiKeyLastUsedNextWriteAt = new Map<string, number>();

/** Test hook: forgets which keys this process wrote last_used_at for. */
export const resetApiKeyLastUsedWrites = (): void => {
	apiKeyLastUsedNextWriteAt.clear();
};

const recordApiKeyUse = (
	admin: SupabaseClient<Database>,
	row: ApiKeyRow,
	nowMs: number = Date.now(),
): void => {
	const storedMs = row.last_used_at ? Date.parse(row.last_used_at) : Number.NaN;
	if (
		Number.isFinite(storedMs) &&
		nowMs - storedMs < API_KEY_LAST_USED_WRITE_INTERVAL_MS
	) {
		return;
	}
	const nextWriteAt = apiKeyLastUsedNextWriteAt.get(row.id);
	if (nextWriteAt !== undefined && nowMs < nextWriteAt) {
		return;
	}
	const plannedNextWriteAt = nowMs + API_KEY_LAST_USED_WRITE_INTERVAL_MS;
	apiKeyLastUsedNextWriteAt.delete(row.id);
	apiKeyLastUsedNextWriteAt.set(row.id, plannedNextWriteAt);
	while (apiKeyLastUsedNextWriteAt.size > API_KEY_LAST_USED_TRACKED_MAX) {
		const oldest = apiKeyLastUsedNextWriteAt.keys().next().value;
		if (oldest === undefined) break;
		apiKeyLastUsedNextWriteAt.delete(oldest);
	}
	const forget = (reason: string) => {
		if (apiKeyLastUsedNextWriteAt.get(row.id) === plannedNextWriteAt) {
			apiKeyLastUsedNextWriteAt.set(
				row.id,
				Date.now() + API_KEY_LAST_USED_RETRY_BACKOFF_MS,
			);
		}
		console.warn("[api-keys] last_used_at update failed:", reason);
	};
	// Fire-and-forget, but it must run: a postgrest-js builder only sends its
	// request when then() is called, so the previous `void builder` never
	// reached the database.
	void apiKeysTable(admin)
		.update({ last_used_at: new Date(nowMs).toISOString() })
		.eq("id", row.id)
		.then(
			({ error }) => {
				if (error) forget(error.message);
			},
			(error: unknown) => {
				forget(error instanceof Error ? error.message : String(error));
			},
		);
};
