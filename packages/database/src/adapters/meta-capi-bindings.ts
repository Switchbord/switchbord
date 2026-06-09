import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { extractPayloadRecord } from "./shared";

export type MetaCapiEventName =
	| "Lead"
	| "QuoteRequested"
	| "Purchase"
	| "QualifiedLead";

export interface MetaCapiBinding {
	readonly id: string;
	readonly workspaceId: string;
	readonly channelId: string;
	readonly providerAccountId: string | null;
	readonly datasetId: string;
	readonly pageId: string | null;
	readonly wabaId: string | null;
	readonly phoneNumberId: string | null;
	readonly eventSourceUrl: string | null;
	readonly enabled: boolean;
	readonly dryRun: boolean;
	readonly testEventCode: string | null;
	readonly allowedEventNames: readonly MetaCapiEventName[];
	readonly healthStatus: "not_verified" | "ok" | "failing" | "disabled";
	readonly lastVerifiedAt: string | null;
	readonly metadata: Record<string, unknown>;
}

type MetaCapiBindingRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly channel_id: string;
	readonly provider_account_id?: string | null;
	readonly dataset_id: string;
	readonly page_id?: string | null;
	readonly waba_id?: string | null;
	readonly phone_number_id?: string | null;
	readonly event_source_url?: string | null;
	readonly enabled: boolean;
	readonly dry_run: boolean;
	readonly test_event_code?: string | null;
	readonly allowed_event_names?: readonly string[] | null;
	readonly health_status?: string | null;
	readonly last_verified_at?: string | null;
	readonly metadata?: Json | null;
};

type ChannelBindingDefaultsRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly provider_account_id?: string | null;
	readonly waba_id?: string | null;
	readonly phone_number_id?: string | null;
};

type ProviderAccountRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly metadata?: Json | null;
};

export interface ResolveMetaCapiBindingInput {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly includeDisabled?: boolean;
}

export interface UpsertMetaCapiBindingInput {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly providerAccountId?: string | null;
	readonly datasetId: string;
	readonly pageId?: string | null;
	readonly wabaId?: string | null;
	readonly phoneNumberId?: string | null;
	readonly eventSourceUrl?: string | null;
	readonly testEventCode?: string | null;
	readonly enabled?: boolean;
	readonly dryRun?: boolean;
	readonly allowedEventNames?: readonly MetaCapiEventName[];
	readonly lastVerifiedAt?: string | null;
	readonly healthStatus?: "not_verified" | "ok" | "failing" | "disabled";
	readonly metadata?: Record<string, unknown>;
}

const BINDING_SELECT =
	"id, workspace_id, channel_id, provider_account_id, dataset_id, page_id, waba_id, phone_number_id, event_source_url, enabled, dry_run, test_event_code, allowed_event_names, health_status, last_verified_at, metadata";

const EVENT_NAMES = new Set<MetaCapiEventName>([
	"Lead",
	"QuoteRequested",
	"Purchase",
	"QualifiedLead",
]);

const normalizeText = (value: string | null | undefined): string | null => {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : null;
};

const normalizeDatasetId = (value: string | null | undefined): string => {
	const datasetId = normalizeText(value);
	if (!datasetId) throw new Error("meta_capi_dataset_id_required");
	return datasetId;
};

const normalizeAllowedEventNames = (
	value: readonly string[] | null | undefined,
): readonly MetaCapiEventName[] => {
	const names = (value ?? ["Lead", "QuoteRequested", "Purchase"]).filter(
		(name): name is MetaCapiEventName =>
			EVENT_NAMES.has(name as MetaCapiEventName),
	);
	return names.length > 0 ? names : ["Lead", "QuoteRequested", "Purchase"];
};

const normalizeHealthStatus = (
	value: string | null | undefined,
): MetaCapiBinding["healthStatus"] => {
	if (
		value === "ok" ||
		value === "failing" ||
		value === "disabled" ||
		value === "not_verified"
	) {
		return value;
	}
	return "not_verified";
};

const readProviderMetadataDatasetId = (row: ProviderAccountRow | null) => {
	const metadata = extractPayloadRecord(row?.metadata ?? null);
	return (
		normalizeText(metadata?.metaCapiDatasetId as string | undefined) ??
		normalizeText(metadata?.meta_capi_dataset_id as string | undefined) ??
		normalizeText(metadata?.capiDatasetId as string | undefined) ??
		normalizeText(metadata?.dataset_id as string | undefined)
	);
};

const mapBindingRow = (
	row: MetaCapiBindingRow,
	providerAccount: ProviderAccountRow | null,
): MetaCapiBinding => {
	const datasetId =
		normalizeText(row.dataset_id) ??
		readProviderMetadataDatasetId(providerAccount);
	if (!datasetId) throw new Error("meta_capi_dataset_id_required");
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		channelId: row.channel_id,
		providerAccountId: row.provider_account_id ?? null,
		datasetId,
		pageId: row.page_id ?? null,
		wabaId: row.waba_id ?? null,
		phoneNumberId: row.phone_number_id ?? null,
		eventSourceUrl: row.event_source_url ?? null,
		enabled: row.enabled,
		dryRun: row.dry_run,
		testEventCode: row.test_event_code ?? null,
		allowedEventNames: normalizeAllowedEventNames(row.allowed_event_names),
		healthStatus: normalizeHealthStatus(row.health_status),
		lastVerifiedAt: row.last_verified_at ?? null,
		metadata: extractPayloadRecord(row.metadata ?? null) ?? {},
	};
};

const readProviderAccount = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly providerAccountId: string | null;
	},
): Promise<ProviderAccountRow | null> => {
	if (!input.providerAccountId) return null;
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_provider_accounts generated types can lag migrations.
	const result = await (admin as any)
		.from("whatsapp_provider_accounts")
		.select("id, workspace_id, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.providerAccountId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read whatsapp provider account: ${result.error.message}`);
	}
	return (result.data as ProviderAccountRow | null) ?? null;
};

export const resolveMetaCapiBindingForChannel = async (
	admin: SupabaseClient<Database>,
	input: ResolveMetaCapiBindingInput,
): Promise<MetaCapiBinding | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: channel_meta_capi_bindings pending generated-types refresh.
	const result = await (admin as any)
		.from("channel_meta_capi_bindings")
		.select(BINDING_SELECT)
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`resolve meta capi binding: ${result.error.message}`);
	}
	const row = result.data as MetaCapiBindingRow | null;
	if (!row) return null;
	if (!input.includeDisabled && !row.enabled) return null;
	const providerAccount = await readProviderAccount(admin, {
		workspaceId: input.workspaceId,
		providerAccountId: row.provider_account_id ?? null,
	});
	return mapBindingRow(row, providerAccount);
};

const readChannelDefaults = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
): Promise<ChannelBindingDefaultsRow> => {
	// biome-ignore lint/suspicious/noExplicitAny: provider_account_id may lag generated types in older local schemas.
	const result = await (admin as any)
		.from("channels")
		.select("id, workspace_id, provider_account_id, waba_id, phone_number_id")
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.channelId)
		.maybeSingle();
	if (result.error)
		throw new Error(`read channel for meta capi: ${result.error.message}`);
	if (!result.data) throw new Error("meta_capi_channel_not_found");
	return result.data as ChannelBindingDefaultsRow;
};

export const upsertMetaCapiBindingInSupabase = async (
	admin: SupabaseClient<Database>,
	input: UpsertMetaCapiBindingInput,
): Promise<MetaCapiBinding> => {
	const datasetId = normalizeDatasetId(input.datasetId);
	if (
		input.enabled === true &&
		input.dryRun === false &&
		(input.healthStatus !== "ok" || !input.lastVerifiedAt)
	) {
		throw new Error("meta_capi_binding_verification_required");
	}
	const channel = await readChannelDefaults(admin, input);
	const providerAccountId =
		input.providerAccountId ?? channel.provider_account_id ?? null;
	const row = {
		workspace_id: input.workspaceId,
		channel_id: input.channelId,
		provider_account_id: providerAccountId,
		provider: "meta_whatsapp_cloud",
		dataset_id: datasetId,
		page_id: normalizeText(input.pageId),
		waba_id: normalizeText(input.wabaId) ?? channel.waba_id ?? null,
		phone_number_id:
			normalizeText(input.phoneNumberId) ?? channel.phone_number_id ?? null,
		event_source_url: normalizeText(input.eventSourceUrl),
		test_event_code: normalizeText(input.testEventCode),
		enabled: input.enabled === true,
		dry_run: input.dryRun !== false,
		allowed_event_names: normalizeAllowedEventNames(input.allowedEventNames),
		last_verified_at: input.lastVerifiedAt ?? null,
		health_status:
			input.healthStatus ??
			(input.enabled === true ? "not_verified" : "disabled"),
		metadata: (input.metadata ?? {}) as Json,
		updated_at: new Date().toISOString(),
	};
	// biome-ignore lint/suspicious/noExplicitAny: channel_meta_capi_bindings pending generated-types refresh.
	const result = await (admin as any)
		.from("channel_meta_capi_bindings")
		.upsert(row, { onConflict: "workspace_id,channel_id" })
		.select(BINDING_SELECT)
		.single();
	if (result.error) {
		throw new Error(`upsert meta capi binding: ${result.error.message}`);
	}
	const providerAccount = await readProviderAccount(admin, {
		workspaceId: input.workspaceId,
		providerAccountId,
	});
	return mapBindingRow(result.data as MetaCapiBindingRow, providerAccount);
};
