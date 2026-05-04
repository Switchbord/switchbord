import type { WhatsappProviderAccount } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { expectData, extractPayloadRecord } from "./shared";

export const WHATSAPP_PROVIDER = "meta_whatsapp_cloud" as const;
export const WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND =
	"meta-access-token" as const;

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
