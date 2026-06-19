import type { ChannelSettingsSummary } from "@repo/domain";
import {
	listWabaPhoneNumbers,
	type MetaPhoneNumberCapAwareness,
	type MetaWabaPhoneNumber,
	resolvePhoneNumberCapAwareness,
} from "@repo/whatsapp/phone-numbers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, Json } from "../../types";
import { readWorkspaceSecret } from "../vault-store";
import { createWorkspaceChannel, listWorkspaceChannels } from "./channels";
import {
	ensureWhatsappProviderAccountForWaba,
	listWhatsappProviderAccounts,
} from "./provider-accounts";
import { extractPayloadRecord } from "./shared";

export type MetaPhoneNumberImportStatus =
	| "not_imported"
	| "imported_active"
	| "imported_inactive";

export interface WorkspaceMetaPhoneNumberListItem extends MetaWabaPhoneNumber {
	readonly importStatus: MetaPhoneNumberImportStatus;
	readonly channelId?: string;
	readonly channelDisplayName?: string;
	readonly channelIsDefault?: boolean;
}

export interface WorkspaceMetaPhoneNumberListResult {
	readonly wabaId: string;
	readonly providerAccountId?: string;
	readonly phoneNumbers: readonly WorkspaceMetaPhoneNumberListItem[];
	readonly channels: readonly ChannelSettingsSummary[];
	readonly cap: MetaPhoneNumberCapAwareness;
}

export interface WorkspaceMetaPhoneNumberImportResult {
	readonly channel: ChannelSettingsSummary;
	readonly channels: readonly ChannelSettingsSummary[];
	readonly phoneNumbers: readonly WorkspaceMetaPhoneNumberListItem[];
	readonly cap: MetaPhoneNumberCapAwareness;
	readonly imported: boolean;
}

type WhatsappProviderAccountSummary = Awaited<
	ReturnType<typeof listWhatsappProviderAccounts>
>[number];

type ProviderAccountMetadata = Record<string, unknown>;

const normalizeId = (value: string | null | undefined) => value?.trim() ?? "";

const normalizeDisplayPhone = (value: string | null | undefined) => {
	const normalized = value?.trim();
	return normalized && normalized.length > 0 ? normalized : undefined;
};

const channelDisplayPhone = (
	phoneNumber: MetaWabaPhoneNumber,
): string | undefined =>
	normalizeDisplayPhone(phoneNumber.display_phone_number) ??
	normalizeDisplayPhone(phoneNumber.id);

const phoneDisplayName = (phoneNumber: MetaWabaPhoneNumber) =>
	phoneNumber.verified_name?.trim() ||
	phoneNumber.display_phone_number?.trim() ||
	`WhatsApp ${phoneNumber.id}`;

const findChannelForPhoneNumber = (
	channels: readonly ChannelSettingsSummary[],
	phoneNumberId: string,
) =>
	channels.find(
		(channel) =>
			normalizeId(channel.phoneNumberId) === normalizeId(phoneNumberId),
	);

const withImportStatus = (
	phoneNumbers: readonly MetaWabaPhoneNumber[],
	channels: readonly ChannelSettingsSummary[],
): readonly WorkspaceMetaPhoneNumberListItem[] =>
	phoneNumbers.map((phoneNumber) => {
		const channel = findChannelForPhoneNumber(channels, phoneNumber.id);
		return {
			...phoneNumber,
			importStatus: channel
				? channel.isActive
					? "imported_active"
					: "imported_inactive"
				: "not_imported",
			channelId: channel?.id,
			channelDisplayName: channel?.displayName,
			channelIsDefault: channel?.isDefault,
		};
	});

const readProviderAccountByWaba = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly wabaId: string },
): Promise<WhatsappProviderAccountSummary | undefined> => {
	const accounts = await listWhatsappProviderAccounts(admin, input.workspaceId);
	return accounts.find(
		(account) =>
			account.isActive &&
			normalizeId(account.wabaId) === normalizeId(input.wabaId),
	);
};

const resolveWabaId = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly wabaId?: string },
): Promise<{
	readonly wabaId: string;
	readonly providerAccount?: WhatsappProviderAccountSummary;
}> => {
	const explicitWabaId = normalizeId(input.wabaId);
	if (explicitWabaId) {
		return {
			wabaId: explicitWabaId,
			providerAccount: await readProviderAccountByWaba(admin, {
				workspaceId: input.workspaceId,
				wabaId: explicitWabaId,
			}),
		};
	}

	const accounts = await listWhatsappProviderAccounts(admin, input.workspaceId);
	const defaultAccount =
		accounts.find((account) => account.isActive && account.isDefault) ??
		accounts.find((account) => account.isActive);
	if (defaultAccount?.wabaId) {
		return { wabaId: defaultAccount.wabaId, providerAccount: defaultAccount };
	}

	const channels = await listWorkspaceChannels(admin, input.workspaceId);
	const defaultChannel =
		channels.find((channel) => channel.isActive && channel.isDefault) ??
		channels.find((channel) => channel.isActive) ??
		channels.find((channel) => normalizeId(channel.wabaId));
	const fallbackWabaId = normalizeId(defaultChannel?.wabaId);
	if (fallbackWabaId) {
		return {
			wabaId: fallbackWabaId,
			providerAccount: await readProviderAccountByWaba(admin, {
				workspaceId: input.workspaceId,
				wabaId: fallbackWabaId,
			}),
		};
	}

	throw new Error("waba_id_required");
};

const capabilityMetadataFromProviderAccount = (
	providerAccount?: WhatsappProviderAccountSummary,
): unknown => {
	const metadata = extractPayloadRecord(
		(providerAccount?.metadata ?? null) as Json,
	) as ProviderAccountMetadata | null;
	return (
		metadata?.business_capability_update ??
		metadata?.businessCapabilityUpdate ??
		metadata?.capabilityUpdate ??
		metadata?.capabilities
	);
};

const readAccessToken = async (workspaceId: string): Promise<string> => {
	const accessToken = await readWorkspaceSecret({
		workspaceId,
		kind: "meta-access-token",
		fallbackValue: keys().WHATSAPP_META_ACCESS_TOKEN,
	});
	if (!accessToken?.trim()) {
		throw new Error("meta_access_token_required");
	}
	return accessToken.trim();
};

export const listWorkspaceMetaPhoneNumbers = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly wabaId?: string;
		/**
		 * Explicit access token override. When provided (e.g. the freshly
		 * exchanged Embedded Signup business token for a brand-new WABA), it is
		 * used instead of the stored workspace `meta-access-token` — so onboarding
		 * a non-default WABA never has to clobber the default WABA's token.
		 */
		readonly accessToken?: string;
	},
): Promise<WorkspaceMetaPhoneNumberListResult> => {
	const workspaceId = normalizeId(input.workspaceId);
	if (!workspaceId) throw new Error("workspace_id_required");

	const { wabaId, providerAccount } = await resolveWabaId(admin, {
		workspaceId,
		wabaId: input.wabaId,
	});
	const accessToken = input.accessToken?.trim()
		? input.accessToken.trim()
		: await readAccessToken(workspaceId);
	const [metaPhoneNumbers, channels] = await Promise.all([
		listWabaPhoneNumbers({ wabaId, accessToken }),
		listWorkspaceChannels(admin, workspaceId),
	]);
	const scopedChannels = channels.filter(
		(channel) => normalizeId(channel.wabaId) === normalizeId(wabaId),
	);
	const phoneNumbers = withImportStatus(metaPhoneNumbers, scopedChannels);
	const cap = resolvePhoneNumberCapAwareness({
		currentCount: metaPhoneNumbers.length,
		capabilityUpdate: capabilityMetadataFromProviderAccount(providerAccount),
	});

	return {
		wabaId,
		providerAccountId: providerAccount?.id,
		phoneNumbers,
		channels,
		cap,
	};
};

export const importWorkspaceMetaPhoneNumber = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly phoneNumberId: string;
		readonly wabaId?: string;
		readonly displayName?: string;
		readonly channelType?: "test" | "production";
		readonly isActive?: boolean;
		/** Explicit token override forwarded to the Meta phone-number list. */
		readonly accessToken?: string;
	},
): Promise<WorkspaceMetaPhoneNumberImportResult> => {
	const workspaceId = normalizeId(input.workspaceId);
	const phoneNumberId = normalizeId(input.phoneNumberId);
	if (!workspaceId) throw new Error("workspace_id_required");
	if (!phoneNumberId) throw new Error("phone_number_id_required");

	const listed = await listWorkspaceMetaPhoneNumbers(admin, {
		workspaceId,
		wabaId: input.wabaId,
		accessToken: input.accessToken,
	});
	const metaPhoneNumber = listed.phoneNumbers.find(
		(phoneNumber) => normalizeId(phoneNumber.id) === phoneNumberId,
	);
	if (!metaPhoneNumber) {
		throw new Error("meta_phone_number_not_found");
	}

	const existingChannel = findChannelForPhoneNumber(
		listed.channels,
		metaPhoneNumber.id,
	);
	if (existingChannel) {
		return {
			channel: existingChannel,
			channels: listed.channels,
			phoneNumbers: listed.phoneNumbers,
			cap: listed.cap,
			imported: false,
		};
	}

	await ensureWhatsappProviderAccountForWaba(admin, {
		workspaceId,
		wabaId: listed.wabaId,
		displayName: input.displayName ?? metaPhoneNumber.verified_name ?? null,
	});

	const channel = await createWorkspaceChannel(admin, {
		workspaceId,
		displayName: input.displayName?.trim() || phoneDisplayName(metaPhoneNumber),
		phoneNumberId: metaPhoneNumber.id,
		wabaId: listed.wabaId,
		phoneNumberE164:
			channelDisplayPhone(metaPhoneNumber) ?? `meta:${metaPhoneNumber.id}`,
		channelType: input.channelType ?? "production",
		isActive: input.isActive ?? true,
	});
	const channels = await listWorkspaceChannels(admin, workspaceId);
	const scopedChannels = channels.filter(
		(item) => normalizeId(item.wabaId) === normalizeId(listed.wabaId),
	);
	const phoneNumbers = withImportStatus(listed.phoneNumbers, scopedChannels);

	return {
		channel,
		channels,
		phoneNumbers,
		cap: listed.cap,
		imported: true,
	};
};
