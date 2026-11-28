import type {
	WabaTokenSecretKind,
	WhatsappProviderAccount,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, Json } from "../../types";
import { isSingleTenantSelfHosted } from "../deployment-mode";
import {
	readDiscoverySecretWithRevision,
	readStoredWorkspaceSecret,
	readWorkspaceSecret,
} from "../vault-store";
import { readAttestedDiscoverySigner } from "./discovery-pairing";
import { expectData, extractPayloadRecord } from "./shared";

export const WHATSAPP_PROVIDER = "meta_whatsapp_cloud" as const;
export const WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND =
	"meta-access-token" as const;

/**
 * Per-WABA access-token slot kinds (Wave 3). The workspace-default provider
 * account uses WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND ("meta-access-token");
 * each additional WABA claims the first free slot below. Expandable: add more
 * slots to both this list, the WorkspaceSecretKind/WabaTokenSecretKind unions,
 * and the secret_kind CHECK constraint migration.
 */
export const WABA_TOKEN_SLOT_KINDS = [
	"meta-access-token-2",
	"meta-access-token-3",
	"meta-access-token-4",
	"meta-access-token-5",
	"meta-access-token-6",
	"meta-access-token-7",
	"meta-access-token-8",
] as const satisfies readonly WabaTokenSecretKind[];

/**
 * Pick the first WABA token slot kind not already used by another provider
 * account in the workspace. Throws when every slot is taken (a workspace would
 * need 9+ WABAs — well beyond realistic; bump the slot list if it ever trips).
 */
export const allocateWabaTokenSlotKind = (
	usedKinds: readonly string[],
): WabaTokenSecretKind => {
	const used = new Set(usedKinds);
	const free = WABA_TOKEN_SLOT_KINDS.find((kind) => !used.has(kind));
	if (!free) {
		throw new Error(
			"whatsapp_provider_account_token_slots_exhausted: all per-WABA token slots are in use for this workspace",
		);
	}
	return free;
};

type WhatsappProviderAccountRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly provider: string;
	readonly waba_id: string;
	readonly display_name: string | null;
	readonly credential_secret_kind: string | null;
	readonly is_default: boolean;
	readonly is_active: boolean;
	readonly metadata: Json | null;
	readonly created_at: string;
	readonly updated_at: string;
};

export type ResolvedWhatsappProviderAccount = WhatsappProviderAccount & {
	readonly channelId: string;
	readonly phoneNumberId: string;
};

const PROVIDER_ACCOUNT_SELECT =
	"id, workspace_id, provider, waba_id, display_name, credential_secret_kind, is_default, is_active, metadata, created_at, updated_at";

const mapWhatsappProviderAccountRow = (
	row: WhatsappProviderAccountRow,
): WhatsappProviderAccount => ({
	id: row.id,
	workspaceId: row.workspace_id,
	provider: row.provider as typeof WHATSAPP_PROVIDER,
	wabaId: row.waba_id,
	displayName: row.display_name ?? undefined,
	credentialSecretKind:
		(row.credential_secret_kind as WhatsappProviderAccount["credentialSecretKind"]) ??
		WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND,
	isDefault: row.is_default,
	isActive: row.is_active,
	metadata: extractPayloadRecord(row.metadata) ?? {},
	createdAt: row.created_at,
	updatedAt: row.updated_at,
});

const normalizeWabaId = (wabaId: string) => wabaId.trim();

export const listWhatsappProviderAccounts = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<readonly WhatsappProviderAccount[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_provider_accounts may lag generated types
	const result = await (admin as any)
		.from("whatsapp_provider_accounts")
		.select(PROVIDER_ACCOUNT_SELECT)
		.eq("workspace_id", workspaceId)
		.eq("provider", WHATSAPP_PROVIDER)
		.order("is_default", { ascending: false })
		.order("created_at", { ascending: true });

	if (result.error) {
		throw new Error(`list whatsapp provider accounts: ${result.error.message}`);
	}

	return ((result.data ?? []) as WhatsappProviderAccountRow[]).map(
		mapWhatsappProviderAccountRow,
	);
};

export const ensureWhatsappProviderAccountForWaba = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly wabaId: string;
		readonly displayName?: string | null;
	},
): Promise<WhatsappProviderAccount> => {
	const wabaId = normalizeWabaId(input.wabaId);
	if (!wabaId) {
		throw new Error("whatsapp_provider_account_waba_id_required");
	}

	const displayName = input.displayName?.trim() || null;
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_provider_accounts may lag generated types
	const existing = await (admin as any)
		.from("whatsapp_provider_accounts")
		.select(PROVIDER_ACCOUNT_SELECT)
		.eq("workspace_id", input.workspaceId)
		.eq("provider", WHATSAPP_PROVIDER)
		.eq("waba_id", wabaId)
		.maybeSingle();

	if (existing.error) {
		throw new Error(
			`read whatsapp provider account: ${existing.error.message}`,
		);
	}

	if (existing.data) {
		const row = existing.data as WhatsappProviderAccountRow;
		if (!row.display_name && displayName) {
			// biome-ignore lint/suspicious/noExplicitAny: whatsapp_provider_accounts may lag generated types
			const update = await (admin as any)
				.from("whatsapp_provider_accounts")
				.update({ display_name: displayName })
				.eq("id", row.id)
				.eq("workspace_id", input.workspaceId)
				.select(PROVIDER_ACCOUNT_SELECT)
				.single();
			return mapWhatsappProviderAccountRow(
				expectData(
					update.data,
					update.error,
					"update whatsapp provider account display name",
				) as WhatsappProviderAccountRow,
			);
		}
		return mapWhatsappProviderAccountRow(row);
	}

	const accounts = await listWhatsappProviderAccounts(admin, input.workspaceId);
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_provider_accounts may lag generated types
	const insert = await (admin as any)
		.from("whatsapp_provider_accounts")
		.insert({
			workspace_id: input.workspaceId,
			provider: WHATSAPP_PROVIDER,
			waba_id: wabaId,
			display_name: displayName,
			credential_secret_kind: WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND,
			is_default: !accounts.some((account) => account.isDefault),
			is_active: true,
		})
		.select(PROVIDER_ACCOUNT_SELECT)
		.single();

	return mapWhatsappProviderAccountRow(
		expectData(
			insert.data,
			insert.error,
			"create whatsapp provider account",
		) as WhatsappProviderAccountRow,
	);
};

export const ensureWhatsappProviderAccountForChannel = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly wabaId: string;
		readonly displayName?: string | null;
	},
): Promise<WhatsappProviderAccount> => {
	const providerAccount = await ensureWhatsappProviderAccountForWaba(admin, {
		workspaceId: input.workspaceId,
		wabaId: input.wabaId,
		displayName: input.displayName,
	});

	// biome-ignore lint/suspicious/noExplicitAny: provider_account_id may lag generated types
	const update = await (admin as any)
		.from("channels")
		.update({ provider_account_id: providerAccount.id })
		.eq("id", input.channelId)
		.eq("workspace_id", input.workspaceId);

	if (update.error) {
		throw new Error(`link channel provider account: ${update.error.message}`);
	}

	return providerAccount;
};

export const resolveWhatsappProviderAccountForChannel = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
): Promise<ResolvedWhatsappProviderAccount | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: provider_account_id may lag generated types
	const channel = await (admin as any)
		.from("channels")
		.select(
			"id, workspace_id, phone_number_id, waba_id, display_name, provider_account_id",
		)
		.eq("id", input.channelId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();

	if (channel.error) {
		throw new Error(
			`resolve channel provider account: ${channel.error.message}`,
		);
	}
	if (!channel.data?.waba_id) return null;

	const existingProviderAccount = channel.data.provider_account_id
		? await readWhatsappProviderAccountById(admin, {
				workspaceId: input.workspaceId,
				providerAccountId: channel.data.provider_account_id,
			})
		: null;
	const providerAccount =
		existingProviderAccount?.wabaId === channel.data.waba_id
			? existingProviderAccount
			: await ensureWhatsappProviderAccountForChannel(admin, {
					workspaceId: input.workspaceId,
					channelId: input.channelId,
					wabaId: channel.data.waba_id,
					displayName: channel.data.display_name,
				});

	if (!providerAccount) return null;

	return {
		...providerAccount,
		channelId: channel.data.id,
		phoneNumberId: channel.data.phone_number_id,
	};
};

const readWhatsappProviderAccountById = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly providerAccountId: string },
): Promise<WhatsappProviderAccount | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_provider_accounts may lag generated types
	const result = await (admin as any)
		.from("whatsapp_provider_accounts")
		.select(PROVIDER_ACCOUNT_SELECT)
		.eq("id", input.providerAccountId)
		.eq("workspace_id", input.workspaceId)
		.eq("provider", WHATSAPP_PROVIDER)
		.maybeSingle();

	if (result.error) {
		throw new Error(`read whatsapp provider account: ${result.error.message}`);
	}

	return result.data
		? mapWhatsappProviderAccountRow(result.data as WhatsappProviderAccountRow)
		: null;
};

/**
 * Persist the credential secret kind that holds this provider account's Meta
 * access token. Used by onboarding when a non-default WABA claims a token slot.
 */
export const setProviderAccountCredentialKind = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly providerAccountId: string;
		readonly kind: WabaTokenSecretKind;
	},
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_provider_accounts may lag generated types
	const update = await (admin as any)
		.from("whatsapp_provider_accounts")
		.update({ credential_secret_kind: input.kind })
		.eq("id", input.providerAccountId)
		.eq("workspace_id", input.workspaceId);
	if (update.error) {
		throw new Error(
			`set provider account credential kind: ${update.error.message}`,
		);
	}
};

/**
 * Resolve the Meta access token for a specific channel/WABA (Wave 3 multi-WABA).
 *
 * Resolution order:
 *   1. channel -> provider account -> credential_secret_kind (per-WABA slot),
 *   2. fall back to the workspace-default "meta-access-token" binding,
 *   3. fall back to the env WHATSAPP_META_ACCESS_TOKEN (self-hosted).
 *
 * Back-compatible: a workspace's default provider account uses
 * "meta-access-token", so single-WABA workspaces behave exactly as before.
 * Callers in the send hot path may pass an already-loaded channel row to avoid
 * a refetch; otherwise pass channelId.
 *
 * Returns undefined when no token can be resolved; callers fail the dispatch
 * loudly as they did before (this function never throws on a missing token).
 */
export const resolveChannelAccessToken = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId?: string | null;
		readonly channel?: {
			readonly id?: string | null;
			readonly waba_id?: string | null;
			readonly provider_account_id?: string | null;
			readonly display_name?: string | null;
		} | null;
		/** allowMissing passthrough for non-send (validation) callers. */
		readonly allowMissing?: boolean;
	},
): Promise<string | undefined> => {
	const fallbackValue = keys().WHATSAPP_META_ACCESS_TOKEN;
	const channelId = input.channel?.id ?? input.channelId ?? null;

	let credentialKind: WabaTokenSecretKind =
		WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND;

	// Resolve the provider account for this channel when we have a channel id.
	// resolveWhatsappProviderAccountForChannel auto-heals provider_account_id
	// and returns the account (with its credential_secret_kind).
	if (channelId) {
		try {
			const providerAccount = await resolveWhatsappProviderAccountForChannel(
				admin,
				{ workspaceId: input.workspaceId, channelId },
			);
			if (providerAccount?.credentialSecretKind) {
				credentialKind = providerAccount.credentialSecretKind;
			}
		} catch {
			// Fall through to the workspace-default token on any resolution error.
			credentialKind = WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND;
		}
	}

	const token = await readWorkspaceSecret({
		workspaceId: input.workspaceId,
		kind: credentialKind,
		fallbackValue,
		allowMissing: input.allowMissing,
	});

	// Defensive fallback: a non-default slot that was never populated should not
	// hard-fail the send — fall back to the workspace-default token, then env.
	if (!token && credentialKind !== WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND) {
		return readWorkspaceSecret({
			workspaceId: input.workspaceId,
			kind: WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND,
			fallbackValue,
			allowMissing: input.allowMissing,
		});
	}

	return token;
};

/** Account-management credentials: never use a shared hosted environment token. */
type ManagementCredentialInput = {
	readonly workspaceId: string;
	readonly credentialKind?: WabaTokenSecretKind;
};

type ManagementToken = { accessToken: string; defaultRevision?: string };
const readManagementToken = async (
	input: ManagementCredentialInput,
	forDiscovery = false,
	admin?: SupabaseClient<Database>,
): Promise<ManagementToken | undefined> => {
	const defaultKind = WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND;
	const slot = input.credentialKind;
	const read = async (kind: WabaTokenSecretKind) =>
		(
			await readStoredWorkspaceSecret({
				workspaceId: input.workspaceId,
				kind,
			})
		)?.trim() || undefined;
	if (slot && slot !== defaultKind) {
		if (!WABA_TOKEN_SLOT_KINDS.some((kind) => kind === slot))
			throw new Error("invalid_waba_token_slot");
		const token = await read(slot);
		if (token) return { accessToken: token };
	}
	if (forDiscovery) {
		const stored = await readDiscoverySecretWithRevision(
			input.workspaceId,
			defaultKind,
		);
		if (stored)
			return { accessToken: stored.secret, defaultRevision: stored.revision };
	} else {
		const token = await read(defaultKind);
		if (token) return { accessToken: token };
	}
	// The env token stands in for the workspace's own token only on a
	// single-tenant self-hosted deployment (fail safe: see deployment-mode.ts).
	const envToken = keys().WHATSAPP_META_ACCESS_TOKEN?.trim();
	if (!envToken || !(await isSingleTenantSelfHosted(admin, input.workspaceId)))
		return undefined;
	return { accessToken: envToken };
};

export const readWabaManagementCredential = async (
	input: ManagementCredentialInput,
) => (await readManagementToken(input))?.accessToken;

type ManagementAccountInput = {
	readonly workspaceId: string;
	readonly wabaId?: string | null;
};

const resolveManagementToken = async (
	admin: SupabaseClient<Database>,
	input: ManagementAccountInput,
	forDiscovery = false,
) => {
	const account = input.wabaId
		? (await listWhatsappProviderAccounts(admin, input.workspaceId)).find(
				(item) => item.isActive && item.wabaId === input.wabaId,
			)
		: undefined;
	return readManagementToken(
		{
			workspaceId: input.workspaceId,
			credentialKind: account?.credentialSecretKind,
		},
		forDiscovery,
		admin,
	);
};

export const resolveWabaManagementAccessToken = async (
	admin: SupabaseClient<Database>,
	input: ManagementAccountInput,
) => (await resolveManagementToken(admin, input))?.accessToken;

/** Only a stored default with an explicit, still-current manual pairing may sign. */
export const resolvePhoneDiscoveryCredentials = async (
	admin: SupabaseClient<Database>,
	input: ManagementAccountInput,
) => {
	const credential = await resolveManagementToken(admin, input, true);
	if (!credential) return undefined;
	const appSecret = credential.defaultRevision
		? await readAttestedDiscoverySigner(admin, input.workspaceId, {
				secret: credential.accessToken,
				revision: credential.defaultRevision,
			})
		: undefined;
	return { accessToken: credential.accessToken, appSecret };
};
