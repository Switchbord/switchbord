// Twenty CRM workspace settings (BORD-1001 foundation).
//
// Non-secret config lives in public.twenty_crm_settings. API key plaintext is
// stored ONLY via the existing Vault pattern (storeWorkspaceSecret /
// readWorkspaceSecret) under kind 'twenty-crm-api-key'. No ciphertext columns
// and no invented crypto scheme.
//
// This slice is dry-run foundation: no HTTP calls, no twenty-client-sdk.

import type { WorkspaceSecretKind } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
} from "../vault-store";

/** Vault secret kind for the Twenty CRM API key (DB CHECK; TS cast until domain union widens). */
export const TWENTY_CRM_API_KEY_SECRET_KIND =
	"twenty-crm-api-key" as WorkspaceSecretKind;

export type TwentyCrmMode = "disabled" | "dry_run" | "live";

export type TwentyCrmWorkspaceSettings = {
	readonly workspaceId: string;
	readonly apiBaseUrl: string;
	readonly defaultOwnerId: string | null;
	readonly mode: TwentyCrmMode;
	readonly lastSyncedAt: string | null;
	readonly lastSyncError: string | null;
	/** True when a Vault binding for twenty-crm-api-key exists (never the key itself). */
	readonly hasApiKey: boolean;
	readonly apiKeyMaskedHint: string | null;
	readonly createdAt: string | null;
	readonly updatedAt: string | null;
};

export type GetTwentyCrmSettingsInput = {
	readonly workspaceId: string;
};

export type UpsertTwentyCrmSettingsInput = {
	readonly workspaceId: string;
	readonly actorUserId?: string;
	readonly apiBaseUrl: string;
	readonly mode?: TwentyCrmMode;
	readonly defaultOwnerId?: string | null;
	/** When provided, persisted to Vault under twenty-crm-api-key. Never logged. */
	readonly apiKey?: string;
};

type TwentyCrmSettingsRow = {
	readonly workspace_id: string;
	readonly api_base_url: string;
	readonly default_owner_id: string | null;
	readonly mode: string;
	readonly last_synced_at: string | null;
	readonly last_sync_error: string | null;
	readonly created_at: string | null;
	readonly updated_at: string | null;
};

const SETTINGS_SELECT =
	"workspace_id, api_base_url, default_owner_id, mode, last_synced_at, last_sync_error, created_at, updated_at";

const MODE_SET = new Set<TwentyCrmMode>(["disabled", "dry_run", "live"]);

const normalizeMode = (value: unknown): TwentyCrmMode =>
	typeof value === "string" && MODE_SET.has(value as TwentyCrmMode)
		? (value as TwentyCrmMode)
		: "disabled";

const normalizeApiBaseUrl = (value: string): string => {
	const trimmed = value.trim().replace(/\/+$/, "");
	if (!trimmed) {
		throw new Error("twenty_crm_api_base_url_required");
	}
	// Allow https (production / self-host) and http (local Twenty only).
	if (!/^https?:\/\/.+/i.test(trimmed)) {
		throw new Error("twenty_crm_api_base_url_invalid");
	}
	return trimmed;
};

const rowToSettings = (
	row: TwentyCrmSettingsRow,
	secret: { hasApiKey: boolean; apiKeyMaskedHint: string | null },
): TwentyCrmWorkspaceSettings => ({
	workspaceId: row.workspace_id,
	apiBaseUrl: row.api_base_url,
	defaultOwnerId: row.default_owner_id,
	mode: normalizeMode(row.mode),
	lastSyncedAt: row.last_synced_at,
	lastSyncError: row.last_sync_error,
	hasApiKey: secret.hasApiKey,
	apiKeyMaskedHint: secret.apiKeyMaskedHint,
	createdAt: row.created_at,
	updatedAt: row.updated_at,
});

const resolveApiKeyBinding = async (
	workspaceId: string,
): Promise<{ hasApiKey: boolean; apiKeyMaskedHint: string | null }> => {
	const bindings = await listWorkspaceSecretBindings(workspaceId);
	const binding = bindings.find(
		(entry) => entry.kind === TWENTY_CRM_API_KEY_SECRET_KIND,
	);
	if (!binding) {
		return { hasApiKey: false, apiKeyMaskedHint: null };
	}
	return {
		hasApiKey: true,
		apiKeyMaskedHint: binding.maskedHint ?? null,
	};
};

export async function getTwentyCrmSettingsFromSupabase(
	admin: SupabaseClient<Database>,
	input: GetTwentyCrmSettingsInput,
): Promise<TwentyCrmWorkspaceSettings | null> {
	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_settings pending generated-types refresh.
	const result = await (admin as any)
		.from("twenty_crm_settings")
		.select(SETTINGS_SELECT)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read twenty crm settings: ${result.error.message}`);
	}
	if (!result.data) return null;
	const secret = await resolveApiKeyBinding(input.workspaceId);
	return rowToSettings(result.data as TwentyCrmSettingsRow, secret);
}

export async function upsertTwentyCrmSettingsInSupabase(
	admin: SupabaseClient<Database>,
	input: UpsertTwentyCrmSettingsInput,
): Promise<TwentyCrmWorkspaceSettings> {
	const apiBaseUrl = normalizeApiBaseUrl(input.apiBaseUrl);
	const mode = normalizeMode(input.mode ?? "disabled");
	const defaultOwnerId =
		input.defaultOwnerId === undefined
			? undefined
			: input.defaultOwnerId === null || input.defaultOwnerId.trim() === ""
				? null
				: input.defaultOwnerId.trim();

	const apiKey = input.apiKey?.trim();
	if (apiKey) {
		await storeWorkspaceSecret({
			workspaceId: input.workspaceId,
			actorUserId: input.actorUserId,
			kind: TWENTY_CRM_API_KEY_SECRET_KIND,
			secret: apiKey,
		});
	}

	const patch: Record<string, unknown> = {
		workspace_id: input.workspaceId,
		api_base_url: apiBaseUrl,
		mode,
		updated_at: new Date().toISOString(),
	};
	if (defaultOwnerId !== undefined) {
		patch.default_owner_id = defaultOwnerId;
	}

	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_settings pending generated-types refresh.
	const result = await (admin as any)
		.from("twenty_crm_settings")
		.upsert(patch, { onConflict: "workspace_id" })
		.select(SETTINGS_SELECT)
		.single();
	if (result.error) {
		throw new Error(`upsert twenty crm settings: ${result.error.message}`);
	}
	const secret = await resolveApiKeyBinding(input.workspaceId);
	return rowToSettings(result.data as TwentyCrmSettingsRow, secret);
}

/**
 * Read the decrypted Twenty API key from Vault. Intended for worker paths in a
 * later PR — this foundation never makes network calls itself.
 */
export async function readTwentyCrmApiKey(input: {
	readonly workspaceId: string;
	readonly allowMissing?: boolean;
}): Promise<string | undefined> {
	return readWorkspaceSecret({
		workspaceId: input.workspaceId,
		kind: TWENTY_CRM_API_KEY_SECRET_KIND,
		allowMissing: input.allowMissing === true,
	});
}

export async function markTwentyCrmSettingsSyncResultInSupabase(
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly lastSyncedAt?: string | null;
		readonly lastSyncError?: string | null;
	},
): Promise<void> {
	// biome-ignore lint/suspicious/noExplicitAny: twenty_crm_settings pending generated-types refresh.
	const result = await (admin as any)
		.from("twenty_crm_settings")
		.update({
			last_synced_at:
				input.lastSyncedAt === undefined
					? new Date().toISOString()
					: input.lastSyncedAt,
			last_sync_error:
				input.lastSyncError === undefined ? null : input.lastSyncError,
			updated_at: new Date().toISOString(),
		})
		.eq("workspace_id", input.workspaceId);
	if (result.error) {
		throw new Error(
			`update twenty crm settings sync result: ${result.error.message}`,
		);
	}
}
