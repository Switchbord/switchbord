import crypto from "node:crypto";
import type {
	ChannelProvider,
	ChannelSettingsSummary,
	CredentialSource,
	CredentialStatus,
	CredentialValidationStatus,
	SettingsOverview,
	WorkspaceSecretKind,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	keys,
	resolveSupabasePublicKey,
	resolveSupabaseServerKey,
} from "../../keys";
import type { Database, Json } from "../../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "../vault-store";
import { writeAuditLogInSupabase } from "./messages";
import {
	classifyPhoneRoutingConflict,
	isPhoneRoutingTriggerConflict,
	isRoutablePhoneNumberId,
	PHONE_ROUTING_CHANNEL_CONFLICT_ERROR,
	type PhoneRoutingClaimCheck,
	PhoneRoutingConflictError,
	preparePhoneNumberRoutingClaim,
	restoreReleasedPhoneRoute,
	type VerifiedPhoneOwnership,
	writePhoneNumberRouting,
} from "./phone-number-routing-claim";
import {
	ensureWhatsappProviderAccountForChannel,
	resolveWabaManagementAccessToken,
} from "./provider-accounts";
import {
	expectData,
	extractPayloadRecord,
	resolveEffectiveProviderApiVersion,
	toJson,
} from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── CHANNELS domain ───
// NOTE: getSettingsOverviewFromSupabase is imported lazily at call-site to
// avoid a circular module-level dependency (workspaces → channels → workspaces).

export const WORKSPACE_CHANNEL_AMBIGUOUS_ERROR = "workspace_channel_ambiguous";
export const WORKSPACE_CHANNEL_NOT_FOUND_ERROR = "workspace_channel_not_found";
export const WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR =
	PHONE_ROUTING_CHANNEL_CONFLICT_ERROR;
/** Settings → re-validate when the workspace has no Meta token of its own. */
export const META_ACCESS_TOKEN_MISSING_ERROR = "missing_access_token";

const CHANNEL_SELECT =
	"id, provider, provider_account_id, channel_type, display_name, phone_number_id, waba_id, phone_number_e164, quality_rating, throughput_tier, is_active, created_at, updated_at, auto_reply_mode, auto_reply_agent_id, marketing_send_mode, mm_api_tos_signed, mm_api_tos_signed_at, mm_api_message_activity_sharing";

type WorkspaceChannelRow = {
	readonly id: string;
	readonly workspace_id?: string | null;
	readonly provider: string;
	readonly provider_account_id?: string | null;
	readonly channel_type: string;
	readonly display_name: string | null;
	readonly phone_number_id: string | null;
	readonly waba_id: string | null;
	readonly phone_number_e164: string | null;
	readonly quality_rating: string | null;
	readonly throughput_tier: string | null;
	readonly is_active: boolean;
	readonly created_at?: string | null;
	readonly updated_at?: string | null;
	readonly auto_reply_mode?: string | null;
	readonly auto_reply_agent_id?: string | null;
	readonly [key: string]: unknown;
};

type WebsiteWidgetChannelRow = {
	readonly id?: string | null;
	readonly workspace_id?: string | null;
	readonly channel_id?: string;
	readonly slug: string;
	readonly is_enabled: boolean;
	readonly allowed_origins: readonly string[] | null;
	readonly theme: Json | null;
	readonly settings: Json | null;
	readonly forms?: Json | null;
	readonly identity_mode?: string | null;
	readonly identity_required?: boolean | null;
	readonly identity_issuer?: string | null;
	readonly identity_audience?: string | null;
	readonly identity_token_ttl_seconds?: number | null;
	readonly created_at?: string | null;
	readonly updated_at?: string | null;
};

export type WorkspaceChannelInput = {
	readonly displayName: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
	readonly phoneNumberE164: string;
	readonly channelType?: "test" | "production";
	readonly isActive?: boolean;
};

export type WorkspaceChannelUpdateInput = Partial<WorkspaceChannelInput> & {
	readonly isActive?: boolean;
};

/**
 * Set by app routes after the workspace's own Meta token listed the number
 * under the WABA being saved. Required to take over a released route that
 * another workspace still holds (see phone-number-routing-claim.ts).
 */
export type PhoneOwnershipInput = {
	readonly verifiedPhoneOwnership?: VerifiedPhoneOwnership;
};

/**
 * Meta returns phone numbers in a display format (e.g. "+1 555-654-7867") via
 * `display_phone_number`, but `channels.phone_number_e164` enforces strict
 * E.164 (`^\+[1-9]\d{1,14}$`, see migration 20260523000000). Normalize before
 * any write so display/test numbers don't trip the CHECK constraint.
 *
 * Strips all non-digit characters, re-adds a leading `+`, and returns the
 * canonical E.164 string when valid. Returns undefined when the input is empty
 * or cannot be coerced into a valid E.164 number (callers then skip the column
 * or fall back to a valid placeholder rather than writing an invalid value).
 */
export const normalizeChannelE164 = (
	raw: string | null | undefined,
): string | undefined => {
	if (!raw) return undefined;
	const digits = raw.replace(/[^\d]/g, "");
	if (!digits) return undefined;
	const candidate = `+${digits}`;
	return /^\+[1-9]\d{1,14}$/.test(candidate) ? candidate : undefined;
};

/**
 * Synthetic, constraint-valid placeholder used when a channel row must be
 * created before a real phone number is known. Must satisfy
 * channels_phone_number_e164_format.
 */
const PLACEHOLDER_CHANNEL_E164 = "+10000000000";

export type WebsiteWidgetChannelInput = {
	readonly workspaceId: string;
	readonly displayName: string;
	readonly slug: string;
	readonly allowedOrigins?: readonly string[];
	readonly isEnabled?: boolean;
	readonly theme?: Record<string, unknown>;
	readonly settings?: Record<string, unknown>;
	readonly forms?: Record<string, unknown>;
	readonly identityMode?: "off" | "signed_hmac" | "signed_jwt";
	readonly identityRequired?: boolean;
	readonly identityIssuer?: string;
	readonly identityAudience?: string;
	readonly identityTokenTtlSeconds?: number;
};

export type WebsiteWidgetChannelUpdateInput = {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly displayName?: string;
	readonly slug?: string;
	readonly allowedOrigins?: readonly string[];
	readonly isEnabled?: boolean;
	readonly theme?: Record<string, unknown>;
	readonly settings?: Record<string, unknown>;
	readonly forms?: Record<string, unknown>;
	readonly identityMode?: "off" | "signed_hmac" | "signed_jwt";
	readonly identityRequired?: boolean;
	readonly identityIssuer?: string;
	readonly identityAudience?: string;
	readonly identityTokenTtlSeconds?: number;
};

const isNumericPhoneNumberId = isRoutablePhoneNumberId;

const extractActiveChannelId = (metadata: Json | undefined | null) => {
	const metadataRecord =
		metadata && typeof metadata === "object"
			? extractPayloadRecord(metadata)
			: null;
	return typeof metadataRecord?.activeChannelId === "string"
		? metadataRecord.activeChannelId
		: null;
};

const readWorkspaceMetadataColumn = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<Json> => {
	const workspace = await admin
		.from("workspaces")
		.select("metadata")
		.eq("id", workspaceId)
		.maybeSingle();

	if (workspace.error) {
		throw new Error(`read workspace metadata: ${workspace.error.message}`);
	}

	return workspace.data?.metadata ?? null;
};

/**
 * `workspaceMetadata` is the `workspaces.metadata` value a caller already
 * read for this workspace. Anything other than `undefined` is trusted as-is
 * (null, and metadata without `activeChannelId`, included), so the row is not
 * read again. `undefined` means "not read yet".
 */
const readWorkspaceActiveChannelId = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	workspaceMetadata?: Json,
): Promise<string | null> =>
	extractActiveChannelId(
		workspaceMetadata !== undefined
			? workspaceMetadata
			: await readWorkspaceMetadataColumn(admin, workspaceId),
	);

const toRecord = (value: Json | null | undefined): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const mapWorkspaceChannel = (
	channel: WorkspaceChannelRow,
	activeChannelId: string | null,
	websiteWidget?: WebsiteWidgetChannelRow | null,
): ChannelSettingsSummary => ({
	id: channel.id,
	provider:
		channel.provider === "website_widget"
			? "website_widget"
			: "meta_whatsapp_cloud",
	providerAccountId: channel.provider_account_id ?? undefined,
	channelType: channel.channel_type === "test" ? "test" : "production",
	displayName: channel.display_name ?? "Unnamed channel",
	phoneNumberId: channel.phone_number_id ?? "",
	wabaId: channel.waba_id ?? "",
	phoneNumberE164: channel.phone_number_e164 ?? "",
	qualityRating: channel.quality_rating ?? undefined,
	throughputTier: channel.throughput_tier ?? undefined,
	isActive: channel.is_active,
	isDefault: Boolean(activeChannelId && channel.id === activeChannelId),
	createdAt:
		typeof channel.created_at === "string" ? channel.created_at : undefined,
	updatedAt:
		typeof channel.updated_at === "string" ? channel.updated_at : undefined,
	autoReplyMode:
		channel.auto_reply_mode === "draft" ||
		channel.auto_reply_mode === "auto_send"
			? channel.auto_reply_mode
			: "off",
	autoReplyAgentId:
		typeof channel.auto_reply_agent_id === "string"
			? channel.auto_reply_agent_id
			: null,
	websiteWidget: websiteWidget
		? {
				id: websiteWidget.id ?? undefined,
				channelId: websiteWidget.channel_id ?? channel.id,
				workspaceId:
					websiteWidget.workspace_id ?? channel.workspace_id ?? undefined,
				slug: websiteWidget.slug,
				isEnabled: websiteWidget.is_enabled,
				allowedOrigins: websiteWidget.allowed_origins ?? [],
				theme: toRecord(websiteWidget.theme),
				settings: toRecord(websiteWidget.settings),
				forms: toRecord(websiteWidget.forms),
				identityMode:
					websiteWidget.identity_mode === "signed_hmac" ||
					websiteWidget.identity_mode === "signed_jwt"
						? websiteWidget.identity_mode
						: "off",
				identityRequired: websiteWidget.identity_required === true,
				identityIssuer: websiteWidget.identity_issuer ?? undefined,
				identityAudience: websiteWidget.identity_audience ?? undefined,
				identityTokenTtlSeconds:
					websiteWidget.identity_token_ttl_seconds ?? undefined,
				createdAt:
					typeof websiteWidget.created_at === "string"
						? websiteWidget.created_at
						: undefined,
				updatedAt:
					typeof websiteWidget.updated_at === "string"
						? websiteWidget.updated_at
						: undefined,
			}
		: undefined,
	// BORD-369: MM API settings (columns may not be in generated types yet)
	marketingSendMode:
		(channel.marketing_send_mode as "cloud_api" | "mm_api" | "mm_api_strict") ??
		"cloud_api",
	mmApiTosSigned: Boolean(channel.mm_api_tos_signed),
	mmApiTosSignedAt:
		typeof channel.mm_api_tos_signed_at === "string"
			? channel.mm_api_tos_signed_at
			: null,
	mmApiMessageActivitySharing:
		channel.mm_api_message_activity_sharing !== false,
});

const compareWorkspaceChannels = (
	left: ChannelSettingsSummary,
	right: ChannelSettingsSummary,
) => {
	if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
	if (left.isActive !== right.isActive) return left.isActive ? -1 : 1;
	return (right.createdAt ?? "").localeCompare(left.createdAt ?? "");
};

export const listWorkspaceChannels = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	/** The workspace's metadata, when the caller already read the row. */
	workspaceMetadata?: Json,
): Promise<readonly ChannelSettingsSummary[]> => {
	const activeChannelId = await readWorkspaceActiveChannelId(
		admin,
		workspaceId,
		workspaceMetadata,
	);
	// biome-ignore lint/suspicious/noExplicitAny: mm_api_* columns may lag generated types
	const result = await (admin as any)
		.from("channels")
		.select(CHANNEL_SELECT)
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });

	if (result.error) {
		throw new Error(`list workspace channels: ${result.error.message}`);
	}

	return ((result.data ?? []) as WorkspaceChannelRow[])
		.filter((channel) => channel.provider !== "website_widget")
		.map((channel) => mapWorkspaceChannel(channel, activeChannelId))
		.sort(compareWorkspaceChannels);
};

export const resolveWorkspaceChannel = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId?: string },
	/** The workspace's metadata, when the caller already read the row. */
	workspaceMetadata?: Json,
): Promise<ChannelSettingsSummary | null> => {
	const activeChannelId = await readWorkspaceActiveChannelId(
		admin,
		input.workspaceId,
		workspaceMetadata,
	);

	if (input.channelId) {
		// Explicit channel IDs must be scoped to the workspace and active.
		// biome-ignore lint/suspicious/noExplicitAny: mm_api_* columns may lag generated types
		const explicit = await (admin as any)
			.from("channels")
			.select(CHANNEL_SELECT)
			.eq("id", input.channelId)
			.eq("workspace_id", input.workspaceId)
			.eq("is_active", true)
			.maybeSingle();

		if (explicit.error) {
			throw new Error(`resolve explicit channel: ${explicit.error.message}`);
		}

		if (!explicit.data) {
			throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
		}

		return mapWorkspaceChannel(
			explicit.data as WorkspaceChannelRow,
			activeChannelId,
		);
	}

	if (activeChannelId) {
		// Workspace metadata default wins only if it still belongs to the workspace
		// and is active. Otherwise we fall through to the canonical active set.
		// biome-ignore lint/suspicious/noExplicitAny: mm_api_* columns may lag generated types
		const defaultChannel = await (admin as any)
			.from("channels")
			.select(CHANNEL_SELECT)
			.eq("id", activeChannelId)
			.eq("workspace_id", input.workspaceId)
			.eq("is_active", true)
			.maybeSingle();

		if (defaultChannel.error) {
			throw new Error(
				`resolve default channel: ${defaultChannel.error.message}`,
			);
		}

		if (defaultChannel.data) {
			const defaultChannelRow = defaultChannel.data as WorkspaceChannelRow;
			if (defaultChannelRow.provider === "meta_whatsapp_cloud") {
				return mapWorkspaceChannel(defaultChannelRow, activeChannelId);
			}
			if (input.channelId) {
				return mapWorkspaceChannel(defaultChannelRow, activeChannelId);
			}
		}
	}

	// biome-ignore lint/suspicious/noExplicitAny: mm_api_* columns may lag generated types
	const active = await (admin as any)
		.from("channels")
		.select(CHANNEL_SELECT)
		.eq("workspace_id", input.workspaceId)
		.eq("is_active", true)
		.order("created_at", { ascending: false });

	if (active.error) {
		throw new Error(`resolve active channel: ${active.error.message}`);
	}

	const activeChannels = ((active.data ?? []) as WorkspaceChannelRow[]).filter(
		(channel) => channel.provider !== "website_widget",
	);
	if (activeChannels.length === 0) return null;
	if (activeChannels.length === 1) {
		return mapWorkspaceChannel(activeChannels[0], activeChannelId);
	}

	throw new Error(WORKSPACE_CHANNEL_AMBIGUOUS_ERROR);
};

const readWorkspaceChannelRow = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
): Promise<WorkspaceChannelRow> => {
	// biome-ignore lint/suspicious/noExplicitAny: mm_api_* columns may lag generated types
	const result = await (admin as any)
		.from("channels")
		.select(CHANNEL_SELECT)
		.eq("id", input.channelId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();

	if (result.error) {
		throw new Error(`read workspace channel: ${result.error.message}`);
	}
	if (!result.data) {
		throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	}

	return result.data as WorkspaceChannelRow;
};

// ─── phone_number_routing writers ───
// Ownership rules: phone-number-routing-claim.ts. Every writer checks the
// claim BEFORE the channel row takes the number, writes the route with a
// workspace guard after it, and undoes its channel write if it lost a race.

const throwIfRoutingConflict = (check: PhoneRoutingClaimCheck) => {
	if (check.kind === "conflict") {
		throw new PhoneRoutingConflictError(check.reason);
	}
};

/** A channel write that a routing trigger refused, as a typed conflict. */
const throwIfRoutingTriggerConflict = async (
	admin: SupabaseClient<Database>,
	error: { readonly code?: string; readonly message?: string } | null,
	input: { readonly workspaceId: string; readonly phoneNumberId: string },
) => {
	if (error && isPhoneRoutingTriggerConflict(error)) {
		throw new PhoneRoutingConflictError(
			await classifyPhoneRoutingConflict(admin, input),
		);
	}
};

/**
 * The explicit move of a released number, in three steps:
 *  1. as soon as the guarded delete succeeded: the previous owner's audit
 *     entry and a structured log line (`phone_routing.released`);
 *  2. the claimant's channel and routing writes (`run`);
 *  3. on success the claimant's audit entry (`phone_routing.moved`); on any
 *     failure the released row is put back (restoreReleasedPhoneRoute), so a
 *     failed move never leaves the number unrouted, and the previous owner's
 *     audit records that.
 * Neither workspace's audit entry names the other workspace.
 */
const claimWithReleasedRoute = async <T>(
	admin: SupabaseClient<Database>,
	claim: PhoneRoutingClaimCheck,
	input: { readonly workspaceId: string; readonly phoneNumberId: string },
	run: () => Promise<{ readonly value: T; readonly channelId: string }>,
): Promise<T> => {
	if (claim.kind !== "moved") return (await run()).value;
	const log = (event: string, extra: Record<string, unknown> = {}) =>
		console.warn(
			JSON.stringify({
				event,
				phone_number_id: input.phoneNumberId,
				from_workspace_id: claim.fromWorkspaceId,
				from_channel_id: claim.fromChannelId,
				to_workspace_id: input.workspaceId,
				...extra,
			}),
		);
	log("phone_routing.released");
	await writeAuditLogInSupabase(admin, {
		workspaceId: claim.fromWorkspaceId,
		action: "settings.channel.phone_routing_released",
		resourceType: "channel",
		resourceId: claim.fromChannelId,
		details: {
			phoneNumberId: input.phoneNumberId,
			reason: "claimed_by_verified_waba_owner",
		},
	});
	let result: { readonly value: T; readonly channelId: string };
	try {
		result = await run();
	} catch (error) {
		const restored = await restoreReleasedPhoneRoute(
			admin,
			claim.released,
		).catch(() => "failed" as const);
		log("phone_routing.release_reverted", { restored });
		await writeAuditLogInSupabase(admin, {
			workspaceId: claim.fromWorkspaceId,
			action: "settings.channel.phone_routing_release_reverted",
			resourceType: "channel",
			resourceId: claim.fromChannelId,
			details: { phoneNumberId: input.phoneNumberId, restored },
		});
		throw error;
	}
	log("phone_routing.moved", { to_channel_id: result.channelId });
	await writeAuditLogInSupabase(admin, {
		workspaceId: input.workspaceId,
		action: "settings.channel.phone_routing_claimed",
		resourceType: "channel",
		resourceId: result.channelId,
		details: {
			phoneNumberId: input.phoneNumberId,
			movedFromReleasedRoute: true,
		},
	});
	return result.value;
};

type ChannelIdentitySnapshot = {
	readonly phone_number_id: string | null;
	readonly waba_id: string | null;
	readonly phone_number_e164: string | null;
	readonly is_active: boolean;
};

/**
 * Undo a channel write whose routing claim lost a race, so the channel does
 * not keep a number that another workspace (or channel) now owns.
 */
const restoreChannelIdentity = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly previous: ChannelIdentitySnapshot;
	},
) => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const restored = await (admin as any)
		.from("channels")
		.update({
			phone_number_id: input.previous.phone_number_id,
			waba_id: input.previous.waba_id,
			...(input.previous.phone_number_e164
				? { phone_number_e164: input.previous.phone_number_e164 }
				: {}),
			is_active: input.previous.is_active,
		})
		.eq("id", input.channelId)
		.eq("workspace_id", input.workspaceId);
	if (restored.error) {
		console.error(
			JSON.stringify({
				event: "phone_routing.restore_failed",
				workspace_id: input.workspaceId,
				channel_id: input.channelId,
				error_message: restored.error.message,
			}),
		);
	}
};

/** Remove a channel this call created whose routing claim lost a race. */
const discardCreatedChannel = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
) => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const removed = await (admin as any)
		.from("channels")
		.delete()
		.eq("id", input.channelId)
		.eq("workspace_id", input.workspaceId);
	if (removed.error) {
		// Keep it, but unused: inactive channels never route a webhook.
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		await (admin as any)
			.from("channels")
			.update({ is_active: false })
			.eq("id", input.channelId)
			.eq("workspace_id", input.workspaceId);
	}
};

const deactivatePhoneNumberRouting = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly phoneNumberId: string;
	},
) => {
	if (!isNumericPhoneNumberId(input.phoneNumberId)) return;
	// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
	const deactivateOld = await (admin as any)
		.from("phone_number_routing")
		.update({ is_active: false })
		.eq("phone_number_id", input.phoneNumberId)
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId);
	if (deactivateOld.error) {
		throw new Error(`deactivate old routing: ${deactivateOld.error.message}`);
	}
};

export const createWebsiteWidgetChannel = async (
	admin: SupabaseClient<Database>,
	input: WebsiteWidgetChannelInput,
): Promise<ChannelSettingsSummary> => {
	const channelId = `${crypto.randomUUID()}`;
	// biome-ignore lint/suspicious/noExplicitAny: nullable provider fields may lag generated types.
	const insert = await (admin as any)
		.from("channels")
		.insert({
			id: channelId,
			workspace_id: input.workspaceId,
			provider: "website_widget" satisfies ChannelProvider,
			channel_type: "production",
			display_name: input.displayName,
			phone_number_id: null,
			waba_id: null,
			phone_number_e164: null,
			provider_account_id: null,
			is_active: true,
		})
		.select("id")
		.single();
	expectData(insert.data, insert.error, "create website widget channel");

	// biome-ignore lint/suspicious/noExplicitAny: website_widget_channels is intentionally introduced before generated types refresh.
	const widgetInsert = await (admin as any)
		.from("website_widget_channels")
		.insert({
			workspace_id: input.workspaceId,
			channel_id: channelId,
			provider: "website_widget",
			slug: input.slug,
			is_enabled: input.isEnabled ?? true,
			allowed_origins: [...(input.allowedOrigins ?? [])],
			theme: toJson(input.theme ?? {}),
			settings: toJson(input.settings ?? {}),
			forms: toJson(input.forms ?? {}),
			identity_mode: input.identityMode ?? "off",
			identity_required: input.identityRequired ?? false,
			identity_issuer: input.identityIssuer ?? null,
			identity_audience: input.identityAudience ?? null,
			identity_token_ttl_seconds: input.identityTokenTtlSeconds ?? 900,
		})
		.select(
			"id, channel_id, slug, is_enabled, allowed_origins, theme, settings, forms, identity_mode, identity_required, identity_issuer, identity_audience, identity_token_ttl_seconds, created_at, updated_at",
		)
		.single();
	if (widgetInsert.error) {
		// Avoid leaving an active orphan channel if slug/config insertion fails.
		// biome-ignore lint/suspicious/noExplicitAny: nullable provider fields may lag generated types.
		await (admin as any)
			.from("channels")
			.update({ is_active: false })
			.eq("id", channelId)
			.eq("workspace_id", input.workspaceId);
		throw new Error(
			`create website widget channel config: ${widgetInsert.error.message}`,
		);
	}
	const websiteWidget = widgetInsert.data as WebsiteWidgetChannelRow;
	const channel = await readWorkspaceChannelRow(admin, {
		workspaceId: input.workspaceId,
		channelId,
	});
	return mapWorkspaceChannel(channel, null, websiteWidget);
};

const readWebsiteWidgetChannelConfig = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
): Promise<WebsiteWidgetChannelRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: website_widget_channels is intentionally introduced before generated types refresh.
	const result = await (admin as any)
		.from("website_widget_channels")
		.select(
			"id, channel_id, slug, is_enabled, allowed_origins, theme, settings, forms, identity_mode, identity_required, identity_issuer, identity_audience, identity_token_ttl_seconds, created_at, updated_at",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read website widget channel: ${result.error.message}`);
	}
	return (result.data as WebsiteWidgetChannelRow | null) ?? null;
};

export const getWebsiteWidgetChannelBySlug = async (
	admin: SupabaseClient<Database>,
	slug: string,
	workspaceId?: string,
): Promise<ChannelSettingsSummary | null> => {
	// The channel row is embedded through the composite foreign key
	// (channel_id, workspace_id, provider) -> channels(id, workspace_id,
	// provider), so the widget and its channel come back in one request. It
	// selects the same channel row the separate read by id + workspace_id did.
	// biome-ignore lint/suspicious/noExplicitAny: website_widget_channels is intentionally introduced before generated types refresh.
	let query = (admin as any)
		.from("website_widget_channels")
		.select(
			`id, workspace_id, channel_id, slug, is_enabled, allowed_origins, theme, settings, forms, identity_mode, identity_required, identity_issuer, identity_audience, identity_token_ttl_seconds, created_at, updated_at, channel:channels!website_widget_channels_channel_provider_fkey(${CHANNEL_SELECT})`,
		)
		.eq("slug", slug);
	if (workspaceId) {
		query = query.eq("workspace_id", workspaceId);
	}
	const widget = await query.maybeSingle();
	if (widget.error) {
		throw new Error(`read website widget by slug: ${widget.error.message}`);
	}
	if (!widget.data) return null;
	const { channel, ...config } = widget.data as WebsiteWidgetChannelRow & {
		readonly channel: WorkspaceChannelRow | null;
	};
	if (!channel) {
		throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	}
	if (channel.provider !== "website_widget") return null;
	return mapWorkspaceChannel(channel, null, config);
};

export const listWebsiteWidgetChannels = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<readonly ChannelSettingsSummary[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: website_widget_channels is intentionally introduced before generated types refresh.
	const widgets = await (admin as any)
		.from("website_widget_channels")
		.select(
			"id, channel_id, slug, is_enabled, allowed_origins, theme, settings, forms, identity_mode, identity_required, identity_issuer, identity_audience, identity_token_ttl_seconds, created_at, updated_at",
		)
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });
	if (widgets.error) {
		throw new Error(`list website widget channels: ${widgets.error.message}`);
	}
	const configs = (widgets.data ?? []) as WebsiteWidgetChannelRow[];
	if (configs.length === 0) return [];
	const channelIds = configs
		.map((config) => config.channel_id)
		.filter((id): id is string => typeof id === "string" && id.length > 0);
	if (channelIds.length === 0) return [];
	// biome-ignore lint/suspicious/noExplicitAny: nullable provider fields may lag generated types.
	const channels = await (admin as any)
		.from("channels")
		.select(CHANNEL_SELECT)
		.eq("workspace_id", workspaceId)
		.eq("provider", "website_widget")
		.in("id", channelIds)
		.order("created_at", { ascending: false });
	if (channels.error) {
		throw new Error(
			`list website widget channel rows: ${channels.error.message}`,
		);
	}
	const configByChannelId = new Map(
		configs.map((config) => [config.channel_id, config] as const),
	);
	return ((channels.data ?? []) as WorkspaceChannelRow[]).map((channel) =>
		mapWorkspaceChannel(channel, null, configByChannelId.get(channel.id)),
	);
};

export const updateWebsiteWidgetChannel = async (
	admin: SupabaseClient<Database>,
	input: WebsiteWidgetChannelUpdateInput,
): Promise<ChannelSettingsSummary> => {
	const existing = await readWorkspaceChannelRow(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
	});
	if (existing.provider !== "website_widget") {
		throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	}
	const configPatch = {
		...(input.slug !== undefined ? { slug: input.slug } : {}),
		...(input.isEnabled !== undefined ? { is_enabled: input.isEnabled } : {}),
		...(input.allowedOrigins !== undefined
			? { allowed_origins: [...input.allowedOrigins] }
			: {}),
		...(input.theme !== undefined ? { theme: toJson(input.theme) } : {}),
		...(input.settings !== undefined
			? { settings: toJson(input.settings) }
			: {}),
		...(input.forms !== undefined ? { forms: toJson(input.forms) } : {}),
		...(input.identityMode !== undefined
			? { identity_mode: input.identityMode }
			: {}),
		...(input.identityRequired !== undefined
			? { identity_required: input.identityRequired }
			: {}),
		...(input.identityIssuer !== undefined
			? { identity_issuer: input.identityIssuer }
			: {}),
		...(input.identityAudience !== undefined
			? { identity_audience: input.identityAudience }
			: {}),
		...(input.identityTokenTtlSeconds !== undefined
			? { identity_token_ttl_seconds: input.identityTokenTtlSeconds }
			: {}),
	} satisfies Record<string, unknown>;
	let websiteWidget = await readWebsiteWidgetChannelConfig(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
	});
	if (Object.keys(configPatch).length > 0) {
		// Update config first so a slug/config validation failure cannot leave a
		// partially renamed parent channel row.
		// biome-ignore lint/suspicious/noExplicitAny: website_widget_channels is intentionally introduced before generated types refresh.
		const update = await (admin as any)
			.from("website_widget_channels")
			.update(configPatch)
			.eq("workspace_id", input.workspaceId)
			.eq("channel_id", input.channelId)
			.select(
				"id, channel_id, slug, is_enabled, allowed_origins, theme, settings, forms, identity_mode, identity_required, identity_issuer, identity_audience, identity_token_ttl_seconds, created_at, updated_at",
			)
			.single();
		websiteWidget = expectData(
			update.data,
			update.error,
			"update website widget channel config",
		) as WebsiteWidgetChannelRow;
	}
	if (input.displayName !== undefined) {
		// biome-ignore lint/suspicious/noExplicitAny: nullable provider fields may lag generated types.
		const channelUpdate = await (admin as any)
			.from("channels")
			.update({ display_name: input.displayName })
			.eq("id", input.channelId)
			.eq("workspace_id", input.workspaceId)
			.eq("provider", "website_widget");
		if (channelUpdate.error) {
			throw new Error(
				`update website widget channel: ${channelUpdate.error.message}`,
			);
		}
	}
	const channel = await readWorkspaceChannelRow(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
	});
	return mapWorkspaceChannel(channel, null, websiteWidget);
};

export const setWebsiteWidgetChannelEnabled = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly isEnabled: boolean;
	},
): Promise<ChannelSettingsSummary> =>
	updateWebsiteWidgetChannel(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
		isEnabled: input.isEnabled,
	});

export const createWorkspaceChannel = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string } & WorkspaceChannelInput &
		PhoneOwnershipInput,
): Promise<ChannelSettingsSummary> => {
	const claim = await preparePhoneNumberRoutingClaim(admin, {
		workspaceId: input.workspaceId,
		phoneNumberId: input.phoneNumberId,
		wabaId: input.wabaId,
		verifiedOwnership: input.verifiedPhoneOwnership,
	});
	throwIfRoutingConflict(claim);

	const channelId = await claimWithReleasedRoute(
		admin,
		claim,
		input,
		async () => {
			// biome-ignore lint/suspicious/noExplicitAny: channel_type may lag generated types
			const insert = await (admin as any)
				.from("channels")
				.insert({
					workspace_id: input.workspaceId,
					provider: "meta_whatsapp_cloud",
					channel_type: input.channelType ?? "production",
					display_name: input.displayName,
					phone_number_id: input.phoneNumberId,
					waba_id: input.wabaId,
					phone_number_e164:
						normalizeChannelE164(input.phoneNumberE164) ??
						PLACEHOLDER_CHANNEL_E164,
					is_active: input.isActive ?? true,
				})
				.select("id")
				.single();
			await throwIfRoutingTriggerConflict(admin, insert.error, input);

			const createdId = expectData(
				insert.data,
				insert.error,
				"create workspace channel",
			).id;
			await ensureWhatsappProviderAccountForChannel(admin, {
				workspaceId: input.workspaceId,
				channelId: createdId,
				wabaId: input.wabaId,
				displayName: input.displayName,
			});
			const routing = await writePhoneNumberRouting(admin, {
				workspaceId: input.workspaceId,
				channelId: createdId,
				phoneNumberId: input.phoneNumberId,
				wabaId: input.wabaId,
				displayPhoneNumber: input.phoneNumberE164,
				isActive: input.isActive ?? true,
			});
			if (routing.kind === "conflict") {
				await discardCreatedChannel(admin, {
					workspaceId: input.workspaceId,
					channelId: createdId,
				});
				throw new PhoneRoutingConflictError(routing.reason);
			}
			return { value: createdId, channelId: createdId };
		},
	);

	return readWorkspaceChannelRow(admin, {
		workspaceId: input.workspaceId,
		channelId,
	}).then((channel) => mapWorkspaceChannel(channel, null));
};

export const updateWorkspaceChannel = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
	} & WorkspaceChannelUpdateInput &
		PhoneOwnershipInput,
): Promise<ChannelSettingsSummary> => {
	const existing = await readWorkspaceChannelRow(admin, input);
	if (existing.provider !== "meta_whatsapp_cloud") {
		throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	}
	const nextPhoneNumberId = input.phoneNumberId ?? existing.phone_number_id;
	const nextWabaId = input.wabaId ?? existing.waba_id;
	const nextPhoneNumberE164 =
		input.phoneNumberE164 ?? existing.phone_number_e164;
	if (!nextPhoneNumberId || !nextWabaId || !nextPhoneNumberE164) {
		throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	}
	const nextIsActive = input.isActive ?? existing.is_active;
	// A save that changes none of the identity columns (number, WABA, display
	// number, active flag) is not a claim: only the other columns are written,
	// so the channels → routing trigger does not fire and no route is touched
	// (renames, channel type: never a Meta check).
	const identityUnchanged =
		nextPhoneNumberId === existing.phone_number_id &&
		nextWabaId === existing.waba_id &&
		nextPhoneNumberE164 === existing.phone_number_e164 &&
		nextIsActive === existing.is_active;
	// Deactivating without changing the number only releases this channel's
	// own route: it never needs (or takes) ownership.
	const releasing =
		!nextIsActive && nextPhoneNumberId === existing.phone_number_id;

	const claim: PhoneRoutingClaimCheck =
		releasing || identityUnchanged
			? { kind: "skipped" }
			: await preparePhoneNumberRoutingClaim(admin, {
					workspaceId: input.workspaceId,
					channelId: input.channelId,
					phoneNumberId: nextPhoneNumberId,
					wabaId: nextWabaId,
					verifiedOwnership: input.verifiedPhoneOwnership,
					reactivating: !existing.is_active && nextIsActive,
				});
	throwIfRoutingConflict(claim);
	await claimWithReleasedRoute(
		admin,
		claim,
		{ workspaceId: input.workspaceId, phoneNumberId: nextPhoneNumberId },
		async () => {
			const providerAccount = await ensureWhatsappProviderAccountForChannel(
				admin,
				{
					workspaceId: input.workspaceId,
					channelId: input.channelId,
					wabaId: nextWabaId,
					displayName: input.displayName ?? existing.display_name,
				},
			);

			const updatePayload: {
				display_name?: string;
				phone_number_id?: string;
				waba_id?: string;
				phone_number_e164?: string;
				channel_type?: "test" | "production";
				is_active?: boolean;
				provider_account_id?: string | null;
			} = {
				...(input.displayName !== undefined
					? { display_name: input.displayName }
					: {}),
				...(input.channelType !== undefined
					? { channel_type: input.channelType }
					: {}),
				...(identityUnchanged
					? {}
					: {
							...(input.phoneNumberId !== undefined
								? { phone_number_id: input.phoneNumberId }
								: {}),
							...(input.wabaId !== undefined ? { waba_id: input.wabaId } : {}),
							...(input.phoneNumberE164 !== undefined
								? { phone_number_e164: input.phoneNumberE164 }
								: {}),
							...(input.isActive !== undefined
								? { is_active: input.isActive }
								: {}),
						}),
				provider_account_id: providerAccount.id,
			};

			// biome-ignore lint/suspicious/noExplicitAny: channel_type may lag generated types
			const update = await (admin as any)
				.from("channels")
				.update(updatePayload)
				.eq("id", input.channelId)
				.eq("workspace_id", input.workspaceId);

			if (update.error) {
				await throwIfRoutingTriggerConflict(admin, update.error, {
					workspaceId: input.workspaceId,
					phoneNumberId: nextPhoneNumberId,
				});
				throw new Error(`update workspace channel: ${update.error.message}`);
			}

			// An identity-unchanged save is not a claim: no route is written.
			if (releasing && !identityUnchanged) {
				await deactivatePhoneNumberRouting(admin, {
					workspaceId: input.workspaceId,
					channelId: input.channelId,
					phoneNumberId: nextPhoneNumberId,
				});
			} else if (!identityUnchanged) {
				const routing = await writePhoneNumberRouting(admin, {
					workspaceId: input.workspaceId,
					channelId: input.channelId,
					phoneNumberId: nextPhoneNumberId,
					wabaId: nextWabaId,
					displayPhoneNumber: nextPhoneNumberE164,
					isActive: nextIsActive,
				});
				if (routing.kind === "conflict") {
					await restoreChannelIdentity(admin, {
						workspaceId: input.workspaceId,
						channelId: input.channelId,
						previous: {
							phone_number_id: existing.phone_number_id,
							waba_id: existing.waba_id,
							phone_number_e164: existing.phone_number_e164,
							is_active: existing.is_active,
						},
					});
					throw new PhoneRoutingConflictError(routing.reason);
				}
			}
			return { value: undefined, channelId: input.channelId };
		},
	);
	if (
		existing.phone_number_id &&
		existing.phone_number_id !== nextPhoneNumberId &&
		isNumericPhoneNumberId(existing.phone_number_id)
	) {
		await deactivatePhoneNumberRouting(admin, {
			workspaceId: input.workspaceId,
			channelId: input.channelId,
			phoneNumberId: existing.phone_number_id,
		});
	}

	const activeChannelId = await readWorkspaceActiveChannelId(
		admin,
		input.workspaceId,
	);
	return readWorkspaceChannelRow(admin, input).then((channel) =>
		mapWorkspaceChannel(channel, activeChannelId),
	);
};

export const deactivateWorkspaceChannel = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
): Promise<ChannelSettingsSummary> => {
	const existing = await readWorkspaceChannelRow(admin, input);
	if (existing.provider !== "meta_whatsapp_cloud") {
		// biome-ignore lint/suspicious/noExplicitAny: nullable provider fields may lag generated types.
		const update = await (admin as any)
			.from("channels")
			.update({ is_active: false })
			.eq("id", input.channelId)
			.eq("workspace_id", input.workspaceId);
		if (update.error) {
			throw new Error(`deactivate workspace channel: ${update.error.message}`);
		}
		const activeChannelId = await readWorkspaceActiveChannelId(
			admin,
			input.workspaceId,
		);
		return readWorkspaceChannelRow(admin, input).then((channel) =>
			mapWorkspaceChannel(channel, activeChannelId),
		);
	}
	if (!existing.phone_number_id) {
		throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	}
	const channel = await updateWorkspaceChannel(admin, {
		...input,
		isActive: false,
	});
	await deactivatePhoneNumberRouting(admin, {
		workspaceId: input.workspaceId,
		channelId: input.channelId,
		phoneNumberId: existing.phone_number_id,
	});
	return channel;
};

export const setDefaultWorkspaceChannel = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
): Promise<ChannelSettingsSummary> => {
	const channel = await readWorkspaceChannelRow(admin, input);
	if (!channel.is_active) {
		throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	}

	const workspace = await admin
		.from("workspaces")
		.select("id, metadata")
		.eq("id", input.workspaceId)
		.single();
	if (workspace.error) {
		throw new Error(
			`read workspace for default channel: ${workspace.error.message}`,
		);
	}

	const metadataUpdate = await admin
		.from("workspaces")
		.update({
			metadata: mergeChannelMetadata(workspace.data.metadata, {
				activeChannelId: input.channelId,
			}),
		})
		.eq("id", input.workspaceId);

	if (metadataUpdate.error) {
		throw new Error(`set default channel: ${metadataUpdate.error.message}`);
	}

	return mapWorkspaceChannel(channel, input.channelId);
};

export const workspaceSecretDescriptors: ReadonlyArray<{
	readonly fallbackEnvKey?:
		| "META_WEBHOOK_VERIFY_TOKEN"
		| "WEBHOOK_SIGNATURE_SECRET"
		| "WHATSAPP_META_ACCESS_TOKEN"
		| "OPENAI_API_KEY"
		| "ANTHROPIC_API_KEY"
		| "OPENROUTER_API_KEY"
		| "GROQ_API_KEY";
	readonly id: WorkspaceSecretKind;
	readonly label: string;
	readonly description: string;
}> = [
	{
		id: "meta-access-token",
		label: "Meta access token",
		description: "Outbound provider dispatch token.",
		fallbackEnvKey: "WHATSAPP_META_ACCESS_TOKEN",
	},
	{
		id: "webhook-signing-secret",
		label: "Webhook signing secret",
		description: "Inbound webhook signature validation secret.",
		fallbackEnvKey: "WEBHOOK_SIGNATURE_SECRET",
	},
	{
		id: "meta-verify-token",
		label: "Meta verify token",
		description: "Webhook verification challenge token.",
		fallbackEnvKey: "META_WEBHOOK_VERIFY_TOKEN",
	},
	{
		id: "openai-api-key",
		label: "OpenAI API key",
		description: "Workspace-scoped API key for OpenAI models.",
		fallbackEnvKey: "OPENAI_API_KEY",
	},
	{
		id: "anthropic-api-key",
		label: "Anthropic API key",
		description: "Workspace-scoped API key for Anthropic models.",
		fallbackEnvKey: "ANTHROPIC_API_KEY",
	},
	{
		id: "openrouter-api-key",
		label: "OpenRouter API key",
		description: "Workspace-scoped API key for OpenRouter models.",
		fallbackEnvKey: "OPENROUTER_API_KEY",
	},
	{
		id: "groq-api-key",
		label: "Groq API key",
		description: "Workspace-scoped API key for Groq STT and inference.",
		fallbackEnvKey: "GROQ_API_KEY",
	},
	{
		id: "gb-agent-tool-surface-token",
		label: "GB agent connector token",
		description:
			"Workspace-scoped bearer token for the draft-only GB agent connector.",
	},
	{
		id: "wildix-wms-token",
		label: "Wildix WMS token",
		description:
			"Workspace-scoped WMS token used only server-side for Wildix click-to-call.",
	},
] as const;

export const buildCredentialStatus = (input: {
	readonly configured: boolean;
	readonly description: string;
	readonly id: CredentialStatus["id"];
	readonly label: string;
	readonly managedBy: CredentialStatus["managedBy"];
	readonly source: CredentialSource;
	readonly validationStatus: CredentialValidationStatus;
	readonly maskedValue?: string;
	readonly lastValidatedAt?: string;
	readonly lastErrorCode?: string;
	readonly errorMessage?: string;
	readonly validationDetails?: CredentialStatus["validationDetails"];
}): CredentialStatus => ({
	id: input.id,
	label: input.label,
	description: input.description,
	configured: input.configured,
	source: input.source,
	managedBy: input.managedBy,
	maskedValue: input.maskedValue,
	lastValidatedAt: input.lastValidatedAt,
	validationStatus: input.validationStatus,
	lastErrorCode: input.lastErrorCode,
	errorMessage: input.errorMessage,
	validationDetails: input.validationDetails,
});

export const resolvePlatformCredentialStatuses =
	(): readonly CredentialStatus[] => {
		const env = keys();

		return [
			buildCredentialStatus({
				id: "supabase-publishable",
				label: "Supabase publishable key",
				description: "Browser-safe auth bootstrap key.",
				configured: Boolean(resolveSupabasePublicKey(env)),
				source: "environment",
				managedBy: "platform",
				validationStatus: "valid",
			}),
			buildCredentialStatus({
				id: "supabase-server",
				label: "Supabase server key",
				description: "Privileged server-side access for app and workers.",
				configured: Boolean(resolveSupabaseServerKey(env)),
				source: "environment",
				managedBy: "platform",
				validationStatus: "valid",
			}),
			buildCredentialStatus({
				id: "supabase-db-url",
				label: "Supabase DB URL",
				description:
					"Required for workspace-managed Vault secret writes from setup/settings APIs.",
				configured: Boolean(env.SUPABASE_DB_URL?.trim()),
				source: "environment",
				managedBy: "platform",
				validationStatus: env.SUPABASE_DB_URL?.trim() ? "valid" : "invalid",
				lastErrorCode: env.SUPABASE_DB_URL?.trim()
					? undefined
					: "workspace_secret_store_unavailable",
			}),
		];
	};

export const resolveWorkspaceCredentialStatuses = async (
	workspaceId: string,
): Promise<readonly CredentialStatus[]> => {
	const bindings = await listWorkspaceSecretBindings(workspaceId);
	const bindingMap = new Map(
		bindings.map((binding) => [binding.kind, binding]),
	);

	return workspaceSecretDescriptors.map((descriptor) => {
		const binding = bindingMap.get(descriptor.id);
		// SECURITY: Env-var fallback is dev-only. In production, every
		// workspace MUST provide its own vault-bound secret — reading a
		// global process env var for per-workspace customer credentials
		// would leak one tenant's token to another. See BORD-152.
		const allowEnvFallback = process.env.NODE_ENV !== "production";
		const fallbackValue =
			allowEnvFallback && descriptor.fallbackEnvKey
				? process.env[descriptor.fallbackEnvKey]?.trim()
				: undefined;
		const source: CredentialSource = binding
			? "vault"
			: fallbackValue
				? "environment"
				: "missing";

		return buildCredentialStatus({
			id: descriptor.id,
			label: descriptor.label,
			description: descriptor.description,
			configured: Boolean(binding ?? fallbackValue),
			source,
			managedBy: "workspace",
			maskedValue:
				binding?.maskedHint ??
				(source === "environment" ? "Environment-managed (dev)" : undefined),
			lastValidatedAt: binding?.lastValidatedAt,
			validationStatus: binding?.validationStatus ?? "unknown",
			lastErrorCode: binding?.lastErrorCode,
			errorMessage: binding?.errorMessage,
			validationDetails: binding?.validationDetails,
		});
	});
};

export const readPrimaryChannel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	workspaceMetadata?: Json,
): Promise<ChannelSettingsSummary> => {
	// One workspaces read at most: reuse the caller's metadata, or read it once
	// here and hand it to resolveWorkspaceChannel as well.
	const metadata =
		workspaceMetadata !== undefined
			? workspaceMetadata
			: await readWorkspaceMetadataColumn(admin, workspaceId);
	const activeChannelId = extractActiveChannelId(metadata);
	const channel = await resolveWorkspaceChannel(
		admin,
		{ workspaceId },
		metadata,
	);

	if (channel) return channel;

	// No channel configured yet — return a zero-state placeholder.
	// Do NOT call ensureDefaultChannel here; inserting a placeholder row
	// on a read path causes duplicate (workspace_id, phone_number_e164)
	// violations once the user saves their real channel in step 2.
	return {
		id: "",
		provider: "meta_whatsapp_cloud" as const,
		channelType: "production" as const,
		displayName: "Not configured",
		phoneNumberId: "",
		wabaId: "",
		phoneNumberE164: "",
		isActive: false,
		isDefault: Boolean(activeChannelId),
		marketingSendMode: "cloud_api",
		mmApiTosSigned: false,
		mmApiTosSignedAt: null,
		mmApiMessageActivitySharing: true,
	};
};

export const ensureDefaultChannel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
) => {
	const env = keys();
	const upsert = await admin
		.from("channels")
		.upsert(
			{
				workspace_id: workspaceId,
				waba_id: env.DEFAULT_CHANNEL_WABA_ID,
				phone_number_id: env.DEFAULT_CHANNEL_PHONE_NUMBER_ID ?? "default-phone",
				phone_number_e164: env.DEFAULT_CHANNEL_PHONE_E164 ?? "+100****0000",
				display_name: env.DEFAULT_CHANNEL_DISPLAY_NAME,
				is_active: true,
			},
			{ onConflict: "workspace_id,phone_number_id" },
		)
		.select("id")
		.single();

	return expectData(upsert.data, upsert.error, "ensure default channel").id;
};

export const updateChannelSettingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly displayName: string;
		readonly isActive: boolean;
		readonly phoneNumberId: string;
		readonly wabaId: string;
		readonly phoneNumberE164?: string;
		readonly workspaceId: string;
		readonly autoReplyMode?: "off" | "draft" | "auto_send";
		readonly autoReplyAgentId?: string | null;
		// BORD-369: MM API settings
		readonly marketingSendMode?: "cloud_api" | "mm_api" | "mm_api_strict";
		readonly mmApiMessageActivitySharing?: boolean;
	} & PhoneOwnershipInput,
): Promise<SettingsOverview> => {
	// Lazy import to avoid circular dependency (workspaces → channels → workspaces)
	const { getSettingsOverviewFromSupabase } = await import("./workspaces");

	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", input.workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
			return r.data!;
		});
	const { workspaceId } = await resolveWorkspaceContext(admin, {
		workspaceId: workspace.id,
	});

	// Resolve the target channel: find the workspace's current primary channel
	// (by activeChannelId in metadata, or the latest channel, or create a default).
	// We do NOT look up by the new phone_number_id because it may not exist yet
	// on the first save — the user is filling in their real credentials to replace
	// the placeholder defaults.
	const metadataRecord =
		workspace.metadata && typeof workspace.metadata === "object"
			? extractPayloadRecord(workspace.metadata)
			: null;
	const activeChannelId =
		typeof metadataRecord?.activeChannelId === "string"
			? metadataRecord.activeChannelId
			: null;

	let targetChannelId: string | null = null;

	if (activeChannelId) {
		const activeChannel = await admin
			.from("channels")
			.select("id")
			.eq("id", activeChannelId)
			.eq("workspace_id", workspaceId)
			.eq("provider", "meta_whatsapp_cloud")
			.maybeSingle();
		if (activeChannel.error) {
			throw new Error(`resolve active channel: ${activeChannel.error.message}`);
		}
		targetChannelId = activeChannel.data?.id ?? null;
	}

	if (!targetChannelId) {
		// No active WhatsApp channel set yet — find the latest WhatsApp channel or create one.
		const latestChannel = await admin
			.from("channels")
			.select("id")
			.eq("workspace_id", workspaceId)
			.eq("provider", "meta_whatsapp_cloud")
			.order("created_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		if (latestChannel.error) {
			throw new Error(`resolve target channel: ${latestChannel.error.message}`);
		}

		if (latestChannel.data) {
			targetChannelId = latestChannel.data.id;
		} else {
			// No WhatsApp channel row at all — insert one directly with the real credentials
			// the caller is providing. Using ensureDefaultChannel here risks a
			// unique constraint violation on (workspace_id, phone_number_e164) if
			// the placeholder e164 "+100****0000" is already used by another row.
			const claim = await preparePhoneNumberRoutingClaim(admin, {
				workspaceId,
				phoneNumberId: input.phoneNumberId,
				wabaId: input.wabaId,
				verifiedOwnership: input.verifiedPhoneOwnership,
			});
			throwIfRoutingConflict(claim);
			await claimWithReleasedRoute(
				admin,
				claim,
				{ workspaceId, phoneNumberId: input.phoneNumberId },
				async () => {
					const inserted = await admin
						.from("channels")
						.insert({
							workspace_id: workspaceId,
							provider: "meta_whatsapp_cloud",
							waba_id: input.wabaId,
							phone_number_id: input.phoneNumberId,
							phone_number_e164:
								normalizeChannelE164(input.phoneNumberE164) ??
								PLACEHOLDER_CHANNEL_E164,
							display_name: input.displayName,
							is_active: input.isActive,
							...(input.autoReplyMode !== undefined
								? { auto_reply_mode: input.autoReplyMode }
								: {}),
							...(input.autoReplyAgentId !== undefined
								? { auto_reply_agent_id: input.autoReplyAgentId }
								: {}),
						})
						.select("id")
						.single();
					if (inserted.error) {
						await throwIfRoutingTriggerConflict(admin, inserted.error, {
							workspaceId,
							phoneNumberId: input.phoneNumberId,
						});
						throw new Error(`create channel: ${inserted.error.message}`);
					}
					// biome-ignore lint/style/noNonNullAssertion: insert + single guarantees data
					const createdChannelId = inserted.data!.id;
					const routing = await writePhoneNumberRouting(admin, {
						workspaceId,
						channelId: createdChannelId,
						phoneNumberId: input.phoneNumberId,
						wabaId: input.wabaId,
						displayPhoneNumber: normalizeChannelE164(input.phoneNumberE164),
						isActive: input.isActive,
					});
					if (routing.kind === "conflict") {
						await discardCreatedChannel(admin, {
							workspaceId,
							channelId: createdChannelId,
						});
						throw new PhoneRoutingConflictError(routing.reason);
					}
					return { value: undefined, channelId: createdChannelId };
				},
			);
			// Return early — payload is already fully written by the INSERT
			return getSettingsOverviewFromSupabase(admin, workspaceId);
		}
	}

	// phone_number_e164 is NOT NULL in the DB — if the user didn't provide one,
	// keep the existing value rather than setting it to empty/null. Normalize
	// Meta's display format to strict E.164 so the CHECK constraint is satisfied.
	const e164 = normalizeChannelE164(input.phoneNumberE164);

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const targetRow = await (admin as any)
		.from("channels")
		.select("phone_number_id, waba_id, phone_number_e164, is_active")
		.eq("id", targetChannelId)
		.eq("workspace_id", workspaceId)
		.single();
	if (targetRow.error) {
		throw new Error(`read target channel: ${targetRow.error.message}`);
	}
	const previous = targetRow.data as ChannelIdentitySnapshot;
	// A save that changes none of the identity columns (number, WABA, display
	// number, active flag) is not a claim: only the other columns are written,
	// so the channels → routing trigger does not fire and no route is touched.
	// Display name, auto-reply and MM API saves never need a Meta check.
	const identityUnchanged =
		input.phoneNumberId === previous.phone_number_id &&
		input.wabaId === previous.waba_id &&
		(!e164 || e164 === previous.phone_number_e164) &&
		input.isActive === previous.is_active;
	// Deactivating without changing the number only releases this channel's
	// own route: it never needs (or takes) ownership.
	const releasing =
		!input.isActive && input.phoneNumberId === previous.phone_number_id;
	// Never let the channel row take a number another workspace owns: the
	// claim is checked before the update (the routing trigger fires on it).
	const claim: PhoneRoutingClaimCheck =
		releasing || identityUnchanged
			? { kind: "skipped" }
			: await preparePhoneNumberRoutingClaim(admin, {
					workspaceId,
					channelId: targetChannelId,
					phoneNumberId: input.phoneNumberId,
					wabaId: input.wabaId,
					verifiedOwnership: input.verifiedPhoneOwnership,
					reactivating: !previous.is_active && input.isActive,
				});
	throwIfRoutingConflict(claim);

	const updatePayload: {
		display_name: string;
		is_active?: boolean;
		phone_number_id?: string;
		waba_id?: string;
		phone_number_e164?: string;
		auto_reply_mode?: "off" | "draft" | "auto_send";
		auto_reply_agent_id?: string | null;
		// BORD-369: MM API settings
		marketing_send_mode?: "cloud_api" | "mm_api" | "mm_api_strict";
		mm_api_message_activity_sharing?: boolean;
	} = {
		display_name: input.displayName,
		...(identityUnchanged
			? {}
			: {
					is_active: input.isActive,
					phone_number_id: input.phoneNumberId,
					waba_id: input.wabaId,
				}),
	};

	// Only update e164 if a non-empty value was provided; otherwise keep the
	// existing DB value so we don't violate the NOT NULL constraint.
	if (e164 && !identityUnchanged) {
		updatePayload.phone_number_e164 = e164;
	}

	if (input.autoReplyMode !== undefined) {
		updatePayload.auto_reply_mode = input.autoReplyMode;
	}

	if (input.autoReplyAgentId !== undefined) {
		updatePayload.auto_reply_agent_id = input.autoReplyAgentId;
	}

	// BORD-369: MM API settings
	if (input.marketingSendMode !== undefined) {
		updatePayload.marketing_send_mode = input.marketingSendMode;
	}
	if (input.mmApiMessageActivitySharing !== undefined) {
		updatePayload.mm_api_message_activity_sharing =
			input.mmApiMessageActivitySharing;
	}

	const settingsChannelId: string = targetChannelId;
	await claimWithReleasedRoute(
		admin,
		claim,
		{ workspaceId, phoneNumberId: input.phoneNumberId },
		async () => {
			// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
			const update = await (admin as any)
				.from("channels")
				.update(updatePayload)
				.eq("id", settingsChannelId)
				.eq("workspace_id", workspaceId);

			if (update.error) {
				await throwIfRoutingTriggerConflict(admin, update.error, {
					workspaceId,
					phoneNumberId: input.phoneNumberId,
				});
				throw new Error(`update channel settings: ${update.error.message}`);
			}

			// Route webhooks for the number to this workspace — only if it owns
			// the route (guarded write, never an upsert over another's row). An
			// identity-unchanged save is not a claim: no route is written.
			if (releasing && !identityUnchanged) {
				await deactivatePhoneNumberRouting(admin, {
					workspaceId,
					channelId: settingsChannelId,
					phoneNumberId: input.phoneNumberId,
				});
			} else if (!identityUnchanged) {
				const routing = await writePhoneNumberRouting(admin, {
					workspaceId,
					channelId: settingsChannelId,
					phoneNumberId: input.phoneNumberId,
					wabaId: input.wabaId,
					displayPhoneNumber: e164 ?? previous.phone_number_e164,
					isActive: input.isActive,
				});
				if (routing.kind === "conflict") {
					await restoreChannelIdentity(admin, {
						workspaceId,
						channelId: settingsChannelId,
						previous,
					});
					throw new PhoneRoutingConflictError(routing.reason);
				}
			}
			return { value: undefined, channelId: settingsChannelId };
		},
	);
	if (
		previous.phone_number_id &&
		previous.phone_number_id !== input.phoneNumberId &&
		isNumericPhoneNumberId(previous.phone_number_id)
	) {
		await deactivatePhoneNumberRouting(admin, {
			workspaceId,
			channelId: targetChannelId,
			phoneNumberId: previous.phone_number_id,
		});
	}

	const metadataUpdate = await admin
		.from("workspaces")
		.update({
			metadata: mergeChannelMetadata(workspace.metadata, {
				activeChannelId: targetChannelId,
			}),
		})
		.eq("id", workspace.id);

	if (metadataUpdate.error) {
		throw new Error(
			`update active channel metadata: ${metadataUpdate.error.message}`,
		);
	}

	// BORD-158: Audit log for channel settings update
	await writeAuditLogInSupabase(admin, {
		workspaceId,
		action: "settings.channel.update",
		resourceType: "channel",
		resourceId: targetChannelId,
		details: {
			displayName: input.displayName,
			isActive: input.isActive,
			phoneNumberId: input.phoneNumberId,
		},
	});

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

// Internal helper for channel metadata updates
const mergeChannelMetadata = (
	existingMetadata: Json,
	update: { readonly activeChannelId?: string },
): Json => {
	const metadataRecord = extractPayloadRecord(existingMetadata) ?? {};
	return {
		...metadataRecord,
		...(update.activeChannelId
			? { activeChannelId: update.activeChannelId }
			: {}),
	} as Json;
};

export const readPrimaryChannelIdentifiers = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
) => {
	// Resolve the same way readPrimaryChannel does — by activeChannelId from
	// workspace metadata, falling back to the latest channel by created_at.
	// Do NOT use ensureDefaultChannel — it upserts a placeholder row which
	// creates a duplicate when the user has already saved their real channel data.
	const workspace = await admin
		.from("workspaces")
		.select("id, metadata")
		.eq("id", workspaceId)
		.single();

	if (workspace.error) {
		throw new Error(`read workspace for channel: ${workspace.error.message}`);
	}

	const metadataRecord =
		workspace.data?.metadata && typeof workspace.data.metadata === "object"
			? (workspace.data.metadata as Record<string, unknown>)
			: null;
	const activeChannelId =
		typeof metadataRecord?.activeChannelId === "string"
			? metadataRecord.activeChannelId
			: null;

	let targetId: string | null = null;
	if (activeChannelId) {
		const active = await admin
			.from("channels")
			.select("id")
			.eq("id", activeChannelId)
			.eq("workspace_id", workspaceId)
			.eq("provider", "meta_whatsapp_cloud")
			.maybeSingle();
		if (active.error) {
			throw new Error(`resolve active channel: ${active.error.message}`);
		}
		targetId = active.data?.id ?? null;
	}

	if (!targetId) {
		// Fall back to latest WhatsApp channel; do not let website widgets provide
		// Meta identifiers for credential validation.
		const latest = await admin
			.from("channels")
			.select("id")
			.eq("workspace_id", workspaceId)
			.eq("provider", "meta_whatsapp_cloud")
			.order("created_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		if (latest.error) {
			throw new Error(`resolve channel: ${latest.error.message}`);
		}

		targetId = latest.data ? latest.data.id : null;
	}

	if (!targetId) {
		// No WhatsApp channel configured — return empty identifiers rather than
		// creating a placeholder row that causes unique constraint violations later.
		return { phone_number_id: "", waba_id: "" };
	}

	const result = await admin
		.from("channels")
		.select("phone_number_id, waba_id")
		.eq("id", targetId)
		.eq("workspace_id", workspaceId)
		.eq("provider", "meta_whatsapp_cloud")
		.single();

	return expectData(result.data, result.error, "read channel identifiers");
};

export const upsertWorkspaceSecretsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId?: string;
		readonly workspaceId: string;
		readonly secrets: ReadonlyArray<{
			readonly kind: WorkspaceSecretKind;
			readonly value: string;
		}>;
	},
): Promise<SettingsOverview> => {
	// Lazy import to avoid circular dependency
	const { getSettingsOverviewFromSupabase } = await import("./workspaces");

	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", input.workspaceId)
			.single()
	).data!;

	for (const secret of input.secrets) {
		await storeWorkspaceSecret({
			workspaceId: workspace.id,
			actorUserId: input.actorUserId,
			kind: secret.kind,
			secret: secret.value,
		});
	}

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const validateWorkspaceSecretsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<SettingsOverview> => {
	// Lazy import to avoid circular dependency
	const { getSettingsOverviewFromSupabase } = await import("./workspaces");

	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const channel = await readPrimaryChannelIdentifiers(admin, workspace.id);
	// Tenant credentials are validated with the tenant's own token only (the
	// WABA's slot token, else the workspace default; the env token only when
	// SELF_HOSTED=true). Never the platform WHATSAPP_META_ACCESS_TOKEN: it can
	// read every onboarded tenant's numbers, so a "valid" verdict would prove
	// nothing about this workspace and would leak another tenant's details.
	const metaAccessToken = (
		await resolveWabaManagementAccessToken(admin, {
			workspaceId: workspace.id,
			wabaId: channel.waba_id?.trim() || undefined,
		})
	)?.trim();

	// Until a phone is configured there is no phone node to validate against.
	// Do not write a token verdict based on a request to the Graph root.
	const phoneNumberId = channel.phone_number_id?.trim();
	if (metaAccessToken && phoneNumberId && /^\d+$/.test(phoneNumberId)) {
		try {
			const apiVersion = resolveEffectiveProviderApiVersion();
			const response = await fetch(
				`https://graph.facebook.com/${apiVersion}/${phoneNumberId}?fields=verified_name,display_phone_number`,
				{
					headers: {
						Authorization: `Bearer ${metaAccessToken}`,
					},
					cache: "no-store",
				},
			);

			if (!response.ok) {
				const body = (await response.json().catch(() => null)) as {
					error?: {
						code?: number;
						message?: string;
						type?: string;
					};
				} | null;
				const errorCode =
					typeof body?.error?.code === "number"
						? `meta_graph_${body.error.code}`
						: "meta_token_validation_failed";
				const errorMessage = body?.error?.message ?? "Token validation failed";
				const errorType = body?.error?.type;

				await updateWorkspaceSecretValidation({
					workspaceId: workspace.id,
					kind: "meta-access-token",
					validationStatus: "invalid",
					lastErrorCode: errorCode,
					errorMessage,
					validationDetails: {
						endpoint: response.url,
						phone_number_id: channel.phone_number_id,
						response_code: response.status,
						error_type: errorType,
					},
				});
			} else {
				const responseBody = (await response.json().catch(() => null)) as {
					verified_name?: string;
					display_phone_number?: string;
				} | null;
				await updateWorkspaceSecretValidation({
					workspaceId: workspace.id,
					kind: "meta-access-token",
					validationStatus: "valid",
					errorMessage: undefined,
					validationDetails: {
						endpoint: response.url,
						phone_number_id: channel.phone_number_id,
						response_code: response.status,
						verified_name: responseBody?.verified_name,
						display_phone_number: responseBody?.display_phone_number,
					},
				});
			}
		} catch {
			await updateWorkspaceSecretValidation({
				workspaceId: workspace.id,
				kind: "meta-access-token",
				validationStatus: "invalid",
				lastErrorCode: "meta_token_validation_failed",
				errorMessage: "Network or parsing error during token validation",
			});
		}
	}

	for (const kind of [
		"webhook-signing-secret",
		"meta-verify-token",
	] satisfies readonly WorkspaceSecretKind[]) {
		const secret = await readWorkspaceSecret({
			workspaceId: workspace.id,
			kind,
			fallbackValue:
				kind === "webhook-signing-secret"
					? process.env.WEBHOOK_SIGNATURE_SECRET
					: process.env.META_WEBHOOK_VERIFY_TOKEN,
			allowMissing: true,
		});

		await updateWorkspaceSecretValidation({
			workspaceId: workspace.id,
			kind,
			validationStatus: secret ? "unknown" : "invalid",
			lastErrorCode: secret ? undefined : "secret_missing",
		});
	}

	// BORD-158: Audit log for secrets validation
	await writeAuditLogInSupabase(admin, {
		workspaceId: workspace.id,
		action: "secrets.validate",
		resourceType: "workspace",
		resourceId: workspace.id,
		details: {
			summary: "Workspace secrets validation completed",
		},
	});

	if (!metaAccessToken) {
		// Nothing to validate the channel with: a clear error, not a silent
		// pass (and never a verdict obtained with the platform token).
		throw new Error(META_ACCESS_TOKEN_MISSING_ERROR);
	}

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const resolveWorkspaceSecretInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly fallbackValue?: string;
		readonly kind: WorkspaceSecretKind;
		readonly workspaceId: string;
		/**
		 * True only when the id was read from a database row (Meta webhook
		 * ingest: the phone's routing row or channel), never when the request
		 * supplied it (`?w=`, a route param, a session). Only then does the
		 * existence check run beside the secret read instead of before it.
		 */
		readonly workspaceIdFromRow?: boolean;
	},
): Promise<string | undefined> => {
	// The workspace row is only an existence check, so read just its id. A
	// missing or unreadable workspace throws the same TypeError as before (the
	// worker classifies it by name).
	const workspaceRead = admin
		.from("workspaces")
		.select("id")
		.eq("id", input.workspaceId)
		.single();
	const assertWorkspaceFound = (read: { readonly data: unknown }) => {
		if (!read.data) {
			// What the former `.data!.id` dereference of a failed read threw.
			throw new TypeError("Cannot read properties of null (reading 'id')");
		}
	};
	const readSecret = () =>
		readWorkspaceSecret({
			workspaceId: input.workspaceId,
			kind: input.kind,
			fallbackValue: input.fallbackValue,
		});

	if (!input.workspaceIdFromRow) {
		// An id from the request may name no workspace: check first, so it never
		// reaches the secret store (the KMS backend audits every read in
		// tenant_secret_reads, and a self-hosted env fallback would be cached
		// under it).
		assertWorkspaceFound(await workspaceRead);
		return readSecret();
	}

	// Webhook hot path, id from a routing row: both reads in one wave. The
	// check still decides first, even when the secret read answered from the
	// cache or the env fallback, or failed.
	const [workspace, secret] = await Promise.allSettled([
		workspaceRead,
		readSecret(),
	]);
	if (workspace.status === "rejected") {
		throw workspace.reason;
	}
	assertWorkspaceFound(workspace.value);
	if (secret.status === "rejected") {
		throw secret.reason;
	}
	return secret.value;
};

// ─── BORD-847: Insights channel selector ───

export interface InsightsChannelOption {
	readonly id: string;
	readonly displayName: string;
	readonly phoneE164: string | null;
	readonly isActive: boolean;
}

/**
 * BORD-847: Lightweight active-channel list for the /insights channel selector.
 *
 * Returns WhatsApp (non-website-widget) channels for the workspace ordered by
 * active-first then most-recent. Unlike `listWorkspaceChannels` this avoids the
 * heavier ChannelSettingsSummary mapping (secrets/widget joins) — the selector
 * only needs id + display name + phone.
 */
export const listWorkspaceChannelsForInsights = async (
	// biome-ignore lint/suspicious/noExplicitAny: generated types may lag.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
): Promise<readonly InsightsChannelOption[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated types may lag.
	const result = await (admin as any)
		.from("channels")
		.select("id, display_name, phone_number_e164, is_active, provider")
		.eq("workspace_id", workspaceId)
		.order("is_active", { ascending: false })
		.order("created_at", { ascending: false });

	if (result.error) {
		throw new Error(
			`list workspace channels for insights: ${result.error.message}`,
		);
	}

	return (
		(result.data ?? []) as Array<{
			id: string;
			display_name: string | null;
			phone_number_e164: string | null;
			is_active: boolean;
			provider: string | null;
		}>
	)
		.filter((channel) => channel.provider !== "website_widget")
		.map((channel) => ({
			id: channel.id,
			displayName: channel.display_name ?? "Unnamed channel",
			phoneE164: channel.phone_number_e164,
			isActive: Boolean(channel.is_active),
		}));
};

/**
 * BORD-847: Read the workspace's pinned default Insights channel id (or null).
 */
export const getWorkspaceDefaultInsightsChannelId = async (
	// biome-ignore lint/suspicious/noExplicitAny: column may lag generated types.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
): Promise<string | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: default_insights_channel_id may lag generated types.
	const result = await (admin as any)
		.from("workspaces")
		.select("default_insights_channel_id")
		.eq("id", workspaceId)
		.maybeSingle();

	if (result.error) {
		throw new Error(`read default insights channel: ${result.error.message}`);
	}

	const value = result.data?.default_insights_channel_id;
	return typeof value === "string" ? value : null;
};

/**
 * BORD-847: Set (or clear, when `channelId` is null) the workspace default
 * Insights channel. Validates that the channel belongs to the workspace before
 * writing — passing a channel from another workspace throws.
 */
export const setWorkspaceDefaultInsightsChannel = async (
	// biome-ignore lint/suspicious/noExplicitAny: column may lag generated types.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	channelId: string | null,
): Promise<void> => {
	if (channelId) {
		// biome-ignore lint/suspicious/noExplicitAny: generated types may lag.
		const owned = await (admin as any)
			.from("channels")
			.select("id")
			.eq("id", channelId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		if (owned.error) {
			throw new Error(`validate channel ownership: ${owned.error.message}`);
		}
		if (!owned.data) {
			throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
		}
	}

	// biome-ignore lint/suspicious/noExplicitAny: default_insights_channel_id may lag generated types.
	const update = await (admin as any)
		.from("workspaces")
		.update({ default_insights_channel_id: channelId })
		.eq("id", workspaceId);

	if (update.error) {
		throw new Error(`set default insights channel: ${update.error.message}`);
	}
};
