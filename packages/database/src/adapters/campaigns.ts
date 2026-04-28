import {
	type Campaign,
	type CampaignAudienceDefinition,
	type CampaignMetadataV1,
	type CampaignTemplateVariable,
	campaignMetadataV1Schema,
	campaignTemplateVariableSchema,
} from "@repo/domain";
import type { TemplateComponent } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
	Database,
	Json,
	Row,
	TablesInsert,
	TablesUpdate,
} from "../../types";
import {
	type MessageStatus,
	shouldProgressStatus,
} from "../status-reconciliation";
import { queueOutboxJobInSupabase } from "./messages";
import { buildSegmentQuery } from "./segment-builder";
import { expectData, nowIso } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── CAMPAIGNS domain ───

export const CAMPAIGN_DISPATCH_BATCH_SIZE = 200;

export const mapCampaignStatus = (
	status: Row<"campaigns">["status"],
): Campaign["status"] => {
	switch (status) {
		case "scheduled":
			return "scheduled";
		case "running":
			return "running";
		case "paused":
			return "paused";
		case "completed":
		case "cancelled":
		case "failed":
		case "archived":
			return "completed";
		default:
			return "draft";
	}
};

type CampaignRowForDomain = Pick<
	Row<"campaigns">,
	"audience" | "id" | "metadata" | "name" | "send_start_at" | "status"
>;

const parseCampaignMetadata = (
	metadata: Json,
): CampaignMetadataV1 | undefined => {
	const parsed = campaignMetadataV1Schema.safeParse(metadata);
	return parsed.success && Object.keys(parsed.data).length > 0
		? parsed.data
		: undefined;
};

const DEFAULT_TEMPLATE_VARIABLE_FALLBACK = "cliente";

type CampaignTemplateBindingForDispatch = {
	readonly templateName?: string;
	readonly locale?: string;
	readonly variables: readonly CampaignTemplateVariable[];
};

type CampaignLaunchPreflightResult = {
	readonly queuedRecipientCount: number;
	readonly dispatchScheduledAt?: string;
};

type ClaimedCampaignRecipient = Row<"campaign_recipients">;

type CampaignContactPersonalization = Pick<
	Row<"contacts">,
	"consent_state" | "id" | "metadata" | "name"
>;

const asRecord = (value: unknown): Record<string, unknown> | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const nonEmptyString = (value: unknown): string | undefined => {
	if (typeof value !== "string") {
		return undefined;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
};

const extractTemplateBindingForDispatch = (
	metadata: Json,
): CampaignTemplateBindingForDispatch | undefined => {
	const parsedBinding = parseCampaignMetadata(metadata)?.templateBinding;
	if (parsedBinding) {
		return parsedBinding;
	}

	// Be permissive for legacy campaign metadata where templateBinding.locale was
	// absent: keep current locale behavior while still honoring variables/name.
	const rawBinding = asRecord(asRecord(metadata)?.templateBinding);
	if (!rawBinding) {
		return undefined;
	}

	const variables = Array.isArray(rawBinding.variables)
		? rawBinding.variables.flatMap((variable) => {
				const parsed = campaignTemplateVariableSchema.safeParse(variable);
				return parsed.success ? [parsed.data] : [];
			})
		: [];

	return {
		templateName: nonEmptyString(rawBinding.templateName),
		locale: nonEmptyString(rawBinding.locale),
		variables,
	};
};

const resolveContactName = (
	contact: CampaignContactPersonalization | undefined,
): string | undefined => nonEmptyString(contact?.name);

const resolveContactFirstName = (
	contact: CampaignContactPersonalization | undefined,
): string | undefined => {
	const explicitFirstName = nonEmptyString(
		asRecord(contact?.metadata)?.first_name,
	);
	if (explicitFirstName) {
		return explicitFirstName;
	}

	const name = resolveContactName(contact);
	return name?.split(/\s+/)[0];
};

const resolveCampaignTemplateVariableText = (
	variable: CampaignTemplateVariable,
	contact: CampaignContactPersonalization | undefined,
): string => {
	const fallback =
		nonEmptyString(variable.fallback) ?? DEFAULT_TEMPLATE_VARIABLE_FALLBACK;

	switch (variable.source) {
		case "literal":
			return nonEmptyString(variable.value) ?? fallback;
		case "contact.name":
			return resolveContactName(contact) ?? fallback;
		case "contact.first_name":
			return resolveContactFirstName(contact) ?? fallback;
	}
};

const buildCampaignTemplateComponents = (
	variables: readonly CampaignTemplateVariable[],
	contact: CampaignContactPersonalization | undefined,
): readonly TemplateComponent[] => {
	const bodyVariables = variables
		.filter((variable) => variable.component === "body")
		.sort((left, right) => left.index - right.index);

	if (bodyVariables.length === 0) {
		return [];
	}

	return [
		{
			type: "body",
			parameters: bodyVariables.map((variable) => ({
				type: "text" as const,
				text: resolveCampaignTemplateVariableText(variable, contact),
			})),
		},
	];
};

const renderCampaignTemplateBodyPreview = (
	preview: string | null | undefined,
	templateComponents: readonly TemplateComponent[],
): string => {
	const templatePreview = nonEmptyString(preview);
	if (!templatePreview) {
		return "";
	}

	const bodyComponent = templateComponents.find(
		(component) => component.type === "body",
	);
	let rendered = templatePreview;
	bodyComponent?.parameters?.forEach((parameter, index) => {
		const replacement = nonEmptyString(parameter.text) ?? "";
		rendered = rendered.replace(
			new RegExp(`{{\\s*${index + 1}\\s*}}`, "g"),
			replacement,
		);
	});
	return rendered;
};

export const mapCampaignRowToDomain = (
	campaign: CampaignRowForDomain,
	options: {
		readonly deliveredCount?: number;
		readonly failedCount?: number;
		readonly messageTemplate?: string;
		readonly sentCount?: number;
	} = {},
): Campaign => ({
	id: campaign.id,
	name: campaign.name,
	audience: campaign.audience,
	status: mapCampaignStatus(campaign.status),
	sendStartAt: campaign.send_start_at ?? undefined,
	messageTemplate: options.messageTemplate ?? "Unmapped template",
	sentCount: options.sentCount ?? 0,
	deliveredCount: options.deliveredCount ?? 0,
	failedCount: options.failedCount ?? 0,
	metadata: parseCampaignMetadata(campaign.metadata),
});

type CampaignRecipientStatus = Row<"campaign_recipients">["status"];

const isCampaignRecipientStatus = (
	status: Row<"messages">["status"],
): status is CampaignRecipientStatus =>
	status === "accepted" ||
	status === "sent" ||
	status === "delivered" ||
	status === "read" ||
	status === "failed";

const extractCampaignRecipientIdentity = (
	primaryPayload: Json,
	fallbackPayload?: Json,
): { campaignId?: string; campaignRecipientId?: string } => {
	const primary = asRecord(primaryPayload);
	const fallback = asRecord(fallbackPayload);
	return {
		campaignId:
			nonEmptyString(primary?.campaignId) ??
			nonEmptyString(fallback?.campaignId),
		campaignRecipientId:
			nonEmptyString(primary?.campaignRecipientId) ??
			nonEmptyString(fallback?.campaignRecipientId),
	};
};

type CampaignRecipientMessageRef = Pick<Row<"messages">, "id" | "payload">;

export const reconcileCampaignRecipientStatusInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly message: CampaignRecipientMessageRef;
		readonly status: Row<"messages">["status"];
		readonly timestamp?: string;
		readonly errorCode?: string | null;
		readonly errorMessage?: string | null;
		readonly fallbackPayload?: Json;
	},
): Promise<boolean> => {
	if (!isCampaignRecipientStatus(input.status)) {
		return false;
	}

	const identity = extractCampaignRecipientIdentity(
		input.message.payload,
		input.fallbackPayload,
	);
	let recipient: Row<"campaign_recipients"> | null = null;

	if (identity.campaignRecipientId) {
		let recipientByIdQuery = admin
			.from("campaign_recipients")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("id", identity.campaignRecipientId);
		if (identity.campaignId) {
			recipientByIdQuery = recipientByIdQuery.eq(
				"campaign_id",
				identity.campaignId,
			);
		}
		const recipientByIdResult = await recipientByIdQuery.maybeSingle();
		if (recipientByIdResult.error) {
			throw new Error(
				`reconcileCampaignRecipientStatus: load recipient ${identity.campaignRecipientId}: ${recipientByIdResult.error.message}`,
			);
		}
		recipient = recipientByIdResult.data;
	}

	if (!recipient) {
		let recipientByMessageQuery = admin
			.from("campaign_recipients")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("message_id", input.message.id);
		if (identity.campaignId) {
			recipientByMessageQuery = recipientByMessageQuery.eq(
				"campaign_id",
				identity.campaignId,
			);
		}
		const recipientByMessageResult =
			await recipientByMessageQuery.maybeSingle();
		if (recipientByMessageResult.error) {
			throw new Error(
				`reconcileCampaignRecipientStatus: load recipient for message ${input.message.id}: ${recipientByMessageResult.error.message}`,
			);
		}
		recipient = recipientByMessageResult.data;
	}

	if (!recipient) {
		return false;
	}

	const nextStatus = input.status;
	const currentStatus = recipient.status;
	const shouldUpdateStatus = shouldProgressStatus(
		currentStatus as MessageStatus,
		nextStatus as MessageStatus,
	);
	const eventAt = input.timestamp ?? nowIso();
	const patch: Partial<Row<"campaign_recipients">> = {};

	if (recipient.message_id !== input.message.id) {
		patch.message_id = input.message.id;
	}

	if (shouldUpdateStatus) {
		patch.status = nextStatus;
	}

	if (
		(nextStatus === "delivered" || nextStatus === "read") &&
		!recipient.delivered_at
	) {
		patch.delivered_at = eventAt;
	}

	if (nextStatus === "read" && !recipient.read_at) {
		patch.read_at = eventAt;
	}

	if (nextStatus === "failed") {
		if (shouldUpdateStatus || currentStatus === "failed") {
			if (!recipient.failed_at) {
				patch.failed_at = eventAt;
			}
			patch.error_code = input.errorCode ?? recipient.error_code;
			patch.error_message = input.errorMessage ?? recipient.error_message;
		}
	} else if (shouldUpdateStatus && currentStatus === "failed") {
		patch.error_code = null;
		patch.error_message = null;
		patch.failed_at = null;
	}

	if (Object.keys(patch).length === 0) {
		return true;
	}

	let updateQuery = admin
		.from("campaign_recipients")
		.update(patch)
		.eq("workspace_id", workspaceId)
		.eq("id", recipient.id);
	if (identity.campaignId) {
		updateQuery = updateQuery.eq("campaign_id", identity.campaignId);
	}
	const updateResult = await updateQuery;
	if (updateResult.error) {
		throw new Error(
			`reconcileCampaignRecipientStatus: update recipient ${recipient.id}: ${updateResult.error.message}`,
		);
	}

	return true;
};

export const listCampaignsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<Campaign[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const campaignsResult = await admin
		.from("campaigns")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("updated_at", { ascending: false });
	const campaignRows = expectData(
		campaignsResult.data,
		campaignsResult.error,
		"list campaigns",
	);

	const templateIds = [
		...new Set(
			campaignRows
				.map((campaign) => campaign.template_id)
				.filter((value): value is string => typeof value === "string"),
		),
	];
	const templateMap = new Map<string, string>();

	if (templateIds.length > 0) {
		const templatesResult = await admin
			.from("templates")
			.select("id, name")
			.in("id", templateIds);
		const templates = expectData(
			templatesResult.data,
			templatesResult.error,
			"fetch campaign templates",
		);
		for (const template of templates) {
			templateMap.set(template.id, template.name);
		}
	}

	const campaignIds = campaignRows.map((campaign) => campaign.id);
	const recipientsResult =
		campaignIds.length > 0
			? await admin
					.from("campaign_recipients")
					.select("campaign_id, status")
					.in("campaign_id", campaignIds)
			: { data: [], error: null };
	const recipients = expectData(
		recipientsResult.data,
		recipientsResult.error,
		"fetch campaign recipients",
	);
	const stats = new Map<
		string,
		{ sent: number; delivered: number; failed: number }
	>();

	for (const recipient of recipients) {
		const current = stats.get(recipient.campaign_id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
		};

		if (
			recipient.status === "accepted" ||
			recipient.status === "sent" ||
			recipient.status === "delivered" ||
			recipient.status === "read"
		) {
			current.sent += 1;
		}

		if (recipient.status === "delivered" || recipient.status === "read") {
			current.delivered += 1;
		}

		if (recipient.status === "failed") {
			current.failed += 1;
		}

		stats.set(recipient.campaign_id, current);
	}

	return campaignRows.map((campaign) => {
		const counts = stats.get(campaign.id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
		};

		return mapCampaignRowToDomain(campaign, {
			messageTemplate:
				(campaign.template_id
					? templateMap.get(campaign.template_id)
					: undefined) ?? "Unmapped template",
			sentCount: counts.sent,
			deliveredCount: counts.delivered,
			failedCount: counts.failed,
		});
	});
};

export const getCampaignByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign | null> => {
	const query = admin
		.from("campaigns")
		.select("*")
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.maybeSingle();
	if (error) throw new Error(`getCampaignById: ${error.message}`);
	if (!data) return null;

	const templateName = data.template_id
		? await (async () => {
				const { data: tmpl } = await admin
					.from("templates")
					.select("name")
					.eq("id", data.template_id as string)
					.maybeSingle();
				return tmpl?.name ?? "Unmapped template";
			})()
		: "Unmapped template";

	const recipientsResult = await admin
		.from("campaign_recipients")
		.select("status")
		.eq("campaign_id", campaignId);
	const recipients = recipientsResult.data ?? [];
	let sentCount = 0;
	let deliveredCount = 0;
	let failedCount = 0;
	for (const r of recipients) {
		if (
			r.status === "accepted" ||
			r.status === "sent" ||
			r.status === "delivered" ||
			r.status === "read"
		) {
			sentCount += 1;
		}
		if (r.status === "delivered" || r.status === "read") {
			deliveredCount += 1;
		}
		if (r.status === "failed") {
			failedCount += 1;
		}
	}

	return mapCampaignRowToDomain(data, {
		messageTemplate: templateName,
		sentCount,
		deliveredCount,
		failedCount,
	});
};

export const createCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly name: string;
		readonly templateId?: string | null;
		readonly audience?: string;
		readonly sendStartAt?: string | null;
		readonly metadata?: Record<string, unknown>;
	},
): Promise<Campaign> => {
	const insert: TablesInsert<"campaigns"> = {
		workspace_id: input.workspaceId,
		channel_id: input.channelId,
		name: input.name,
		template_id: input.templateId ?? null,
		audience: input.audience ?? "all",
		status: "draft",
		send_start_at: input.sendStartAt ?? null,
		metadata: (input.metadata ?? {}) as Json,
	};
	const { data, error } = await admin
		.from("campaigns")
		.insert(insert)
		.select("*")
		.single();
	if (error) throw new Error(`createCampaign: ${error.message}`);
	return mapCampaignRowToDomain(data);
};

const markCampaignLaunchFailed = async (
	admin: SupabaseClient<Database>,
	campaign: Pick<Row<"campaigns">, "id" | "metadata" | "workspace_id">,
	reason: string,
): Promise<void> => {
	const updateResult = await admin
		.from("campaigns")
		.update({
			status: "failed",
			metadata: {
				...asJsonRecord(campaign.metadata),
				launchFailure: {
					reason,
					failedAt: nowIso(),
				},
			} as unknown as Json,
		})
		.eq("id", campaign.id)
		.eq("workspace_id", campaign.workspace_id);
	if (updateResult.error) {
		throw new Error(
			`launchCampaign: mark campaign failed after preflight failure: ${updateResult.error.message}; original failure: ${reason}`,
		);
	}
};

const resolveLaunchTemplate = async (
	admin: SupabaseClient<Database>,
	campaign: Pick<
		Row<"campaigns">,
		"id" | "metadata" | "template_id" | "workspace_id"
	>,
): Promise<void> => {
	const templateBinding = extractTemplateBindingForDispatch(campaign.metadata);
	if (!campaign.template_id && !templateBinding?.templateName) {
		throw new Error(
			"launchCampaign: campaign metadata missing approved template binding",
		);
	}

	if (campaign.template_id) {
		const { data: template, error: templateError } = await admin
			.from("templates")
			.select("id, status")
			.eq("id", campaign.template_id)
			.eq("workspace_id", campaign.workspace_id)
			.maybeSingle();
		if (templateError) {
			throw new Error(
				`launchCampaign: load template ${campaign.template_id}: ${templateError.message}`,
			);
		}
		if (!template) {
			throw new Error(
				`launchCampaign: template ${campaign.template_id} not found in workspace ${campaign.workspace_id}`,
			);
		}
		if (template.status !== "approved") {
			throw new Error(
				`launchCampaign: template ${campaign.template_id} is not approved`,
			);
		}
		return;
	}

	const { data: templates, error: templateError } = await admin
		.from("templates")
		.select("id, status")
		.eq("workspace_id", campaign.workspace_id)
		.eq("name", templateBinding?.templateName ?? "");
	if (templateError) {
		throw new Error(
			`launchCampaign: load template binding ${templateBinding?.templateName}: ${templateError.message}`,
		);
	}
	if (!templates?.some((template) => template.status === "approved")) {
		throw new Error(
			`launchCampaign: template binding ${templateBinding?.templateName} is not approved`,
		);
	}
};

const preflightCampaignLaunch = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<CampaignLaunchPreflightResult> => {
	const { data: campaign, error: campaignError } = await admin
		.from("campaigns")
		.select("*")
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (campaignError) {
		throw new Error(`launchCampaign: load campaign: ${campaignError.message}`);
	}
	if (!campaign) {
		throw new Error(
			`launchCampaign: campaign ${campaignId} not found in workspace ${workspaceId}`,
		);
	}
	if (
		campaign.status !== "draft" &&
		campaign.status !== "scheduled" &&
		campaign.status !== "running"
	) {
		throw new Error(
			`launchCampaign: campaign ${campaignId} has status '${campaign.status}', expected 'draft', 'scheduled', or 'running'`,
		);
	}

	try {
		const parsedMetadata = campaignMetadataV1Schema.safeParse(
			campaign.metadata,
		);
		const isFuturaCampaign =
			parsedMetadata.success && Object.keys(parsedMetadata.data).length > 0;
		if (isFuturaCampaign) {
			if (!parsedMetadata.data.audienceDefinition) {
				throw new Error(
					"launchCampaign: campaign metadata missing audienceDefinition",
				);
			}
			await resolveLaunchTemplate(admin, campaign);
		}

		await materializeCampaignRecipientsInSupabase(
			admin,
			campaignId,
			workspaceId,
		);

		const { count: queuedRecipientCount, error: queuedError } = await admin
			.from("campaign_recipients")
			.select("id", { count: "exact", head: true })
			.eq("campaign_id", campaignId)
			.eq("workspace_id", workspaceId)
			.eq("status", "queued");
		if (queuedError) {
			throw new Error(
				`launchCampaign: count queued recipients: ${queuedError.message}`,
			);
		}

		const queuedCount = queuedRecipientCount ?? 0;
		if (queuedCount === 0) {
			throw new Error(
				"launchCampaign: zero queued recipients after materialization",
			);
		}

		const maxRecipients = parsedMetadata.success
			? parsedMetadata.data.launchSafety?.maxRecipients
			: undefined;
		if (maxRecipients !== undefined && queuedCount > maxRecipients) {
			throw new Error(
				`launchCampaign: queued recipient count ${queuedCount} exceeds launchSafety.maxRecipients ${maxRecipients}`,
			);
		}

		return {
			queuedRecipientCount: queuedCount,
			dispatchScheduledAt: campaign.send_start_at ?? undefined,
		};
	} catch (error) {
		const reason =
			error instanceof Error ? error.message : "unknown preflight error";
		await markCampaignLaunchFailed(admin, campaign, reason);
		throw error;
	}
};

export const launchCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign> => {
	const preflight = await preflightCampaignLaunch(
		admin,
		campaignId,
		workspaceId,
	);
	const { data, error } = await admin
		.from("campaigns")
		.update({ status: "running" })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.in("status", ["draft", "scheduled", "running"])
		.select("*")
		.single();
	if (error) throw new Error(`launchCampaign: ${error.message}`);
	if (!data) {
		throw new Error(
			`launchCampaign: campaign ${campaignId} not found in launchable state for workspace ${workspaceId}`,
		);
	}

	await queueCampaignOutboxJobIdempotentlyInSupabase(
		admin,
		{
			channelId: data.channel_id,
			jobType: "campaign.dispatch",
			priority: 35,
			dedupeKey: CAMPAIGN_DISPATCH_DEDUPE_KEY(campaignId),
			scheduledAt: preflight.dispatchScheduledAt,
			payload: {
				campaignId,
				queuedRecipientCount: preflight.queuedRecipientCount,
			} as unknown as Json,
		},
		workspaceId,
	);

	return mapCampaignRowToDomain(data);
};

export const pauseCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign> => {
	const query = admin
		.from("campaigns")
		.update({ status: "paused" })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.select("*").single();
	if (error) throw new Error(`pauseCampaign: ${error.message}`);
	return mapCampaignRowToDomain(data);
};

// ─── BORD-88: Schedule campaign for future delivery ───

export const scheduleCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
	sendAt: string,
): Promise<Campaign> => {
	// Validate sendAt is a future date
	const sendDate = new Date(sendAt);
	if (Number.isNaN(sendDate.getTime())) {
		throw new Error(`scheduleCampaign: invalid sendAt date: ${sendAt}`);
	}

	// Verify campaign exists and is in a schedulable state
	const { data: existing, error: loadError } = await admin
		.from("campaigns")
		.select("id, status")
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();

	if (loadError) {
		throw new Error(`scheduleCampaign: load campaign: ${loadError.message}`);
	}
	if (!existing) {
		throw new Error(
			`scheduleCampaign: campaign ${campaignId} not found in workspace ${workspaceId}`,
		);
	}
	if (existing.status !== "draft" && existing.status !== "scheduled") {
		throw new Error(
			`scheduleCampaign: campaign ${campaignId} has status '${existing.status}', expected 'draft' or 'scheduled'`,
		);
	}

	const { data, error } = await admin
		.from("campaigns")
		.update({ status: "scheduled", send_start_at: sendAt })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.select("*")
		.single();

	if (error) throw new Error(`scheduleCampaign: ${error.message}`);
	return mapCampaignRowToDomain(data);
};

export type CampaignRecipientMaterializationResult = {
	readonly materializedCount: number;
	readonly skippedOptOutCount: number;
	readonly duplicateCount: number;
	readonly materializedAt: string;
};

type MaterializationContact = Pick<
	Row<"contacts">,
	"consent_state" | "id" | "subscriber_status"
>;

const isJsonRecord = (value: Json): value is Record<string, Json> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const asJsonRecord = (value: Json): Record<string, Json> =>
	isJsonRecord(value) ? value : {};

const CAMPAIGN_DISPATCH_DEDUPE_KEY = (campaignId: string) =>
	`campaign.dispatch:${campaignId}`;

const CAMPAIGN_DISPATCH_BATCH_DEDUPE_KEY = (
	campaignId: string,
	lastClaimedRecipientId: string,
) =>
	`${CAMPAIGN_DISPATCH_DEDUPE_KEY(campaignId)}:after:${lastClaimedRecipientId}`;

const CAMPAIGN_RECIPIENT_MESSAGE_CLIENT_ID = (recipientId: string) =>
	`campaign-recipient:${recipientId}`;

const CAMPAIGN_RECIPIENT_MESSAGE_DISPATCH_DEDUPE_KEY = (recipientId: string) =>
	`campaign-recipient:${recipientId}:message.dispatch`;

type CampaignOutboxJobInput = Parameters<typeof queueOutboxJobInSupabase>[1];

const queueCampaignOutboxJobIdempotentlyInSupabase = async (
	admin: SupabaseClient<Database>,
	input: CampaignOutboxJobInput,
	workspaceId: string,
): Promise<void> => {
	if (input.dedupeKey) {
		const existingJob = await admin
			.from("outbox_jobs")
			.select("id")
			.eq("workspace_id", workspaceId)
			.eq("dedupe_key", input.dedupeKey)
			.maybeSingle();
		if (existingJob.error) {
			throw new Error(
				`queue ${input.jobType} job idempotently: ${existingJob.error.message}`,
			);
		}
		if (existingJob.data) return;
	}

	await queueOutboxJobInSupabase(admin, input, workspaceId);
};

const countClaimedCampaignRecipientsWithoutMessage = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<number> => {
	const { count, error } = await admin
		.from("campaign_recipients")
		.select("id", { count: "exact", head: true })
		.eq("campaign_id", campaignId)
		.eq("workspace_id", workspaceId)
		.eq("status", "accepted")
		.is("message_id", null);
	if (error) {
		throw new Error(
			`dispatchCampaign: count accepted recipients without messages: ${error.message}`,
		);
	}

	return count ?? 0;
};

const claimQueuedCampaignRecipientsForDispatch = async (
	admin: SupabaseClient<Database>,
	campaign: Pick<Row<"campaigns">, "id" | "workspace_id">,
): Promise<ClaimedCampaignRecipient[]> => {
	const { data: queuedCandidates, error: queuedCandidatesError } = await admin
		.from("campaign_recipients")
		.select("id")
		.eq("campaign_id", campaign.id)
		.eq("workspace_id", campaign.workspace_id)
		.eq("status", "queued")
		.order("created_at", { ascending: true })
		.order("id", { ascending: true })
		.limit(CAMPAIGN_DISPATCH_BATCH_SIZE);
	if (queuedCandidatesError) {
		throw new Error(
			`dispatchCampaign: select recipient claim candidates: ${queuedCandidatesError.message}`,
		);
	}

	const candidateIds = (queuedCandidates ?? []).map(
		(recipient) => recipient.id,
	);
	if (candidateIds.length === 0) {
		return [];
	}

	// Guarded claim: before any message/conversation side effects, transition only
	// still-queued recipients in this campaign/workspace/id set to accepted. The
	// table uses the shared public.message_status enum, so this claim must use an
	// existing enum value rather than a synthetic "processing" state.
	// Concurrent workers that selected the same IDs will update zero rows after the
	// first worker commits because the status predicate is rechecked by Postgres.
	const { data: claimedRecipients, error: claimError } = await admin
		.from("campaign_recipients")
		.update({
			status: "accepted",
			updated_at: nowIso(),
		} as TablesUpdate<"campaign_recipients">)
		.eq("campaign_id", campaign.id)
		.eq("workspace_id", campaign.workspace_id)
		.eq("status", "queued")
		.in("id", candidateIds)
		.select("*");
	if (claimError) {
		throw new Error(
			`dispatchCampaign: claim recipients: ${claimError.message}`,
		);
	}

	const candidatePosition = new Map(
		candidateIds.map((id, index) => [id, index] as const),
	);
	return [...(claimedRecipients ?? [])].sort(
		(left, right) =>
			(candidatePosition.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
			(candidatePosition.get(right.id) ?? Number.MAX_SAFE_INTEGER),
	);
};

const uniqueStrings = (values: readonly (string | undefined)[]): string[] => [
	...new Set(
		values.filter((value): value is string => typeof value === "string"),
	),
];

const readContactsForMaterialization = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds?: readonly string[],
): Promise<MaterializationContact[]> => {
	let query = admin
		.from("contacts")
		.select("id, consent_state, subscriber_status")
		.eq("workspace_id", workspaceId);

	if (contactIds) {
		if (contactIds.length === 0) return [];
		query = query.in("id", [...contactIds]);
	}

	const { data, error } = await query;
	if (error) {
		throw new Error(
			`materializeCampaignRecipients: load contacts: ${error.message}`,
		);
	}

	return data ?? [];
};

const resolveTagAudienceContactIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	audience: CampaignAudienceDefinition,
): Promise<string[]> => {
	const tagIdsFromDefinition = uniqueStrings(audience.tagIds ?? []);
	const tagLabels = uniqueStrings(audience.tagLabels ?? []);
	const resolvedTagIds = new Set<string>();

	if (tagIdsFromDefinition.length > 0) {
		const { data, error } = await admin
			.from("tags")
			.select("id")
			.eq("workspace_id", workspaceId)
			.in("id", tagIdsFromDefinition);
		if (error) {
			throw new Error(
				`materializeCampaignRecipients: load tags by id: ${error.message}`,
			);
		}
		for (const tag of data ?? []) {
			resolvedTagIds.add(tag.id);
		}
	}

	if (tagLabels.length > 0) {
		const { data, error } = await admin
			.from("tags")
			.select("id")
			.eq("workspace_id", workspaceId)
			.in("label", tagLabels);
		if (error) {
			throw new Error(
				`materializeCampaignRecipients: load tags by label: ${error.message}`,
			);
		}
		for (const tag of data ?? []) {
			resolvedTagIds.add(tag.id);
		}
	}

	if (resolvedTagIds.size === 0) return [];

	const { data, error } = await admin
		.from("contact_tag_links")
		.select("contact_id, tag_id")
		.in("tag_id", [...resolvedTagIds]);
	if (error) {
		throw new Error(
			`materializeCampaignRecipients: load tag links: ${error.message}`,
		);
	}

	return uniqueStrings((data ?? []).map((link) => link.contact_id));
};

const resolveAudienceContacts = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	audience: CampaignAudienceDefinition,
): Promise<MaterializationContact[]> => {
	if (audience.kind === "all") {
		return readContactsForMaterialization(admin, workspaceId);
	}

	if (audience.kind === "tags") {
		const contactIds = await resolveTagAudienceContactIds(
			admin,
			workspaceId,
			audience,
		);
		return readContactsForMaterialization(admin, workspaceId, contactIds);
	}

	if (!audience.segment) {
		throw new Error(
			"materializeCampaignRecipients: segment audience missing segment definition",
		);
	}

	const segmentContacts = await buildSegmentQuery(
		admin,
		workspaceId,
		audience.segment,
	);
	const contactIds = uniqueStrings(
		segmentContacts.map((contact) => contact.id),
	);
	return readContactsForMaterialization(admin, workspaceId, contactIds);
};

export const materializeCampaignRecipientsInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<CampaignRecipientMaterializationResult> => {
	const resolvedWorkspaceId = workspaceId;

	const { data: campaign, error: campaignError } = await admin
		.from("campaigns")
		.select("id, workspace_id, metadata")
		.eq("id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();
	if (campaignError) {
		throw new Error(
			`materializeCampaignRecipients: load campaign: ${campaignError.message}`,
		);
	}
	if (!campaign) {
		throw new Error(
			`materializeCampaignRecipients: campaign ${campaignId} not found in workspace ${resolvedWorkspaceId}`,
		);
	}

	const parsedMetadata = campaignMetadataV1Schema.safeParse(campaign.metadata);
	if (!parsedMetadata.success) {
		throw new Error("materializeCampaignRecipients: invalid campaign metadata");
	}

	const audience = parsedMetadata.data.audienceDefinition;
	if (!audience) {
		throw new Error(
			"materializeCampaignRecipients: campaign metadata missing audienceDefinition",
		);
	}

	const audienceContacts = await resolveAudienceContacts(
		admin,
		resolvedWorkspaceId,
		audience,
	);
	const contactsById = new Map<string, MaterializationContact>();
	for (const contact of audienceContacts) {
		contactsById.set(contact.id, contact);
	}

	let skippedOptOutCount = 0;
	const eligibleContactIds: string[] = [];
	for (const contact of contactsById.values()) {
		if (
			contact.consent_state === "opted_out" ||
			contact.subscriber_status === "unsubscribed"
		) {
			skippedOptOutCount++;
			continue;
		}
		eligibleContactIds.push(contact.id);
	}

	let duplicateCount = 0;
	const existingContactIds = new Set<string>();
	if (eligibleContactIds.length > 0) {
		const { data: existingRecipients, error: existingError } = await admin
			.from("campaign_recipients")
			.select("contact_id")
			.eq("campaign_id", campaignId)
			.eq("workspace_id", resolvedWorkspaceId)
			.in("contact_id", eligibleContactIds);
		if (existingError) {
			throw new Error(
				`materializeCampaignRecipients: load existing recipients: ${existingError.message}`,
			);
		}

		for (const recipient of existingRecipients ?? []) {
			existingContactIds.add(recipient.contact_id);
		}
		duplicateCount = existingContactIds.size;
	}

	const rowsToInsert: TablesInsert<"campaign_recipients">[] = eligibleContactIds
		.filter((contactId) => !existingContactIds.has(contactId))
		.map((contactId) => ({
			campaign_id: campaignId,
			contact_id: contactId,
			status: "queued",
			workspace_id: resolvedWorkspaceId,
		}));

	let materializedCount = 0;
	if (rowsToInsert.length > 0) {
		const { data: insertedRows, error: insertError } = await admin
			.from("campaign_recipients")
			.upsert(rowsToInsert, {
				onConflict: "campaign_id,contact_id",
				ignoreDuplicates: true,
			})
			.select("id, contact_id");
		if (insertError) {
			throw new Error(
				`materializeCampaignRecipients: insert recipients: ${insertError.message}`,
			);
		}

		materializedCount = insertedRows?.length ?? 0;
		duplicateCount += rowsToInsert.length - materializedCount;
	}

	const materializedAt = nowIso();
	const result: CampaignRecipientMaterializationResult = {
		materializedCount,
		skippedOptOutCount,
		duplicateCount,
		materializedAt,
	};

	const currentMetadata = isJsonRecord(campaign.metadata)
		? campaign.metadata
		: {};
	const updateResult = await admin
		.from("campaigns")
		.update({
			metadata: {
				...currentMetadata,
				materialization: result,
			} as unknown as Json,
		})
		.eq("id", campaignId)
		.eq("workspace_id", resolvedWorkspaceId);
	if (updateResult.error) {
		throw new Error(
			`materializeCampaignRecipients: update campaign metadata: ${updateResult.error.message}`,
		);
	}

	return result;
};

export const dispatchCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId?: string,
): Promise<{
	readonly dispatched: number;
	readonly failed: number;
	readonly skipped: number;
	readonly total: number;
}> => {
	// 1. Load campaign
	let campaignQuery = admin.from("campaigns").select("*").eq("id", campaignId);
	if (workspaceId) {
		campaignQuery = campaignQuery.eq("workspace_id", workspaceId);
	}
	const { data: campaign, error: campaignError } =
		await campaignQuery.maybeSingle();
	if (campaignError)
		throw new Error(
			`dispatchCampaign: load campaign: ${campaignError.message}`,
		);
	if (!campaign) {
		throw new Error(
			workspaceId
				? `dispatchCampaign: campaign ${campaignId} not found in workspace ${workspaceId}`
				: `dispatchCampaign: campaign ${campaignId} not found`,
		);
	}
	if (campaign.status !== "running") {
		if (campaign.status === "paused" || campaign.status === "cancelled") {
			return { dispatched: 0, failed: 0, skipped: 0, total: 0 };
		}
		throw new Error(
			`dispatchCampaign: campaign ${campaignId} has status '${campaign.status}', expected 'running'`,
		);
	}

	// 2. Resolve template send binding. Metadata binding is authoritative for
	// Futura campaign templates; persisted template_id remains the legacy fallback.
	const templateBinding = extractTemplateBindingForDispatch(campaign.metadata);
	let templateName: string | null = templateBinding?.templateName ?? null;
	let templateLocale: string | undefined = templateBinding?.locale;
	let templatePreview: string | null | undefined;
	if (campaign.template_id) {
		const { data: tmpl, error: templateError } = await admin
			.from("templates")
			.select("name, locale, preview")
			.eq("id", campaign.template_id)
			.eq("workspace_id", campaign.workspace_id)
			.maybeSingle();
		if (templateError) {
			throw new Error(
				`dispatchCampaign: load template ${campaign.template_id}: ${templateError.message}`,
			);
		}
		templateName = templateName ?? tmpl?.name ?? null;
		templateLocale = templateLocale ?? tmpl?.locale ?? undefined;
		templatePreview = tmpl?.preview;
	}

	// 3. Atomically claim a bounded batch of queued recipients before side
	// effects. The claim helper intentionally uses a guarded queued->accepted
	// update with workspace/campaign/id filters so concurrent workers cannot both
	// dispatch the same campaign_recipient.
	const recipients = await claimQueuedCampaignRecipientsForDispatch(
		admin,
		campaign,
	);

	const total = recipients.length;
	if (total === 0) {
		const remainingClaimed = await countClaimedCampaignRecipientsWithoutMessage(
			admin,
			campaignId,
			campaign.workspace_id,
		);
		if (remainingClaimed > 0) {
			return { dispatched: 0, failed: 0, skipped: 0, total: 0 };
		}

		// No queued or claimed-without-message recipients — mark campaign as completed.
		const completeResult = await admin
			.from("campaigns")
			.update({ status: "completed" })
			.eq("id", campaignId)
			.eq("workspace_id", campaign.workspace_id);
		if (completeResult.error) {
			throw new Error(
				`dispatchCampaign: mark campaign completed: ${completeResult.error.message}`,
			);
		}
		return { dispatched: 0, failed: 0, skipped: 0, total: 0 };
	}

	const timestamp = nowIso();
	let dispatched = 0;
	let failed = 0;
	let skipped = 0;

	// BORD-193: pre-fetch contact personalization/consent for all recipients so
	// we can skip opted_out contacts and resolve template variables without
	// per-recipient contact reads.
	const contactIds = Array.from(new Set(recipients.map((r) => r.contact_id)));
	const contactById = new Map<string, CampaignContactPersonalization>();
	if (contactIds.length > 0) {
		const contactRows = await admin
			.from("contacts")
			.select("id, name, metadata, consent_state")
			.eq("workspace_id", campaign.workspace_id)
			.in("id", contactIds);
		if (contactRows.error) {
			throw new Error(
				`dispatchCampaign: load contacts for personalization: ${contactRows.error.message}`,
			);
		}
		for (const row of contactRows.data ?? []) {
			contactById.set(row.id, row);
		}
	}

	// 4. Process each recipient
	for (const recipient of recipients) {
		const contact = contactById.get(recipient.contact_id);
		// BORD-193: skip opted_out recipients before doing any work.
		if (contact?.consent_state === "opted_out") {
			const skippedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "failed",
					error_code: "skipped_opt_out",
					error_message: "contact has opted out via consent ledger",
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (skippedUpdate.error) {
				throw new Error(
					`dispatchCampaign: mark opted-out recipient ${recipient.id} failed: ${skippedUpdate.error.message}`,
				);
			}
			skipped++;
			continue;
		}
		try {
			const templateComponents = buildCampaignTemplateComponents(
				templateBinding?.variables ?? [],
				contact,
			);
			const messageBody = renderCampaignTemplateBodyPreview(
				templatePreview,
				templateComponents,
			);

			// Find or create conversation for this contact
			const existingConv = await admin
				.from("conversations")
				.select("*")
				.eq("workspace_id", campaign.workspace_id)
				.eq("channel_id", campaign.channel_id)
				.eq("contact_id", recipient.contact_id)
				.order("last_message_at", { ascending: false })
				.limit(1)
				.maybeSingle();
			if (existingConv.error) {
				throw new Error(
					`load conversation for contact ${recipient.contact_id}: ${existingConv.error.message}`,
				);
			}

			let conversationId: string;

			if (existingConv.data) {
				conversationId = existingConv.data.id;
				// Update conversation timestamp
				const updateConversationResult = await admin
					.from("conversations")
					.update({ last_message_at: timestamp })
					.eq("id", conversationId)
					.eq("workspace_id", campaign.workspace_id);
				if (updateConversationResult.error) {
					throw new Error(
						`update conversation ${conversationId}: ${updateConversationResult.error.message}`,
					);
				}
			} else {
				// Create new conversation
				const { data: newConv, error: convError } = await admin
					.from("conversations")
					.insert({
						workspace_id: campaign.workspace_id,
						channel_id: campaign.channel_id,
						contact_id: recipient.contact_id,
						subject: "",
						queue: "general",
						status: "open",
						last_message_at: timestamp,
					})
					.select("*")
					.single();
				if (convError) {
					throw new Error(
						`create conversation for contact ${recipient.contact_id}: ${convError.message}`,
					);
				}
				conversationId = newConv.id;
			}

			// Insert message record
			const clientMessageId = CAMPAIGN_RECIPIENT_MESSAGE_CLIENT_ID(
				recipient.id,
			);
			const { data: message, error: msgError } = await admin
				.from("messages")
				.insert({
					workspace_id: campaign.workspace_id,
					conversation_id: conversationId,
					channel_id: campaign.channel_id,
					contact_id: recipient.contact_id,
					client_message_id: clientMessageId,
					direction: "outbound",
					status: "queued",
					send_mode: "template",
					author_label: "Campaign",
					body: messageBody,
					template_name: templateName,
					payload: {
						body: messageBody,
						sendMode: "template",
						templateName,
						...(templateLocale ? { templateLocale } : {}),
						...(templateComponents.length > 0 ? { templateComponents } : {}),
						campaignId,
						campaignRecipientId: recipient.id,
					} as unknown as Json,
				})
				.select("*")
				.single();
			if (msgError) {
				throw new Error(
					`insert message for contact ${recipient.contact_id}: ${msgError.message}`,
				);
			}

			// Queue message.dispatch outbox job
			await queueCampaignOutboxJobIdempotentlyInSupabase(
				admin,
				{
					jobType: "message.dispatch",
					priority: 40, // template priority
					dedupeKey: CAMPAIGN_RECIPIENT_MESSAGE_DISPATCH_DEDUPE_KEY(
						recipient.id,
					),
					payload: {
						body: messageBody,
						conversationId,
						messageId: message.id,
						sendMode: "template",
						templateName,
						...(templateLocale ? { templateLocale } : {}),
						...(templateComponents.length > 0 ? { templateComponents } : {}),
						campaignId,
						campaignRecipientId: recipient.id,
					} as unknown as Json,
				},
				campaign.workspace_id,
			);

			// Update contact outbound timestamp
			const contactUpdateResult = await admin
				.from("contacts")
				.update({ last_outbound_at: timestamp })
				.eq("id", recipient.contact_id)
				.eq("workspace_id", campaign.workspace_id);
			if (contactUpdateResult.error) {
				throw new Error(
					`update contact ${recipient.contact_id}: ${contactUpdateResult.error.message}`,
				);
			}

			// Mark recipient as accepted
			const acceptedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "accepted",
					message_id: message.id,
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (acceptedUpdate.error) {
				throw new Error(
					`mark recipient ${recipient.id} accepted: ${acceptedUpdate.error.message}`,
				);
			}

			dispatched++;
		} catch (err) {
			const errorMessage =
				err instanceof Error ? err.message : "Unknown dispatch error";
			console.error(
				`[dispatchCampaign] failed for recipient ${recipient.id}: ${errorMessage}`,
			);

			// Mark recipient as failed
			const failedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "failed",
					error_message: errorMessage,
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
					failed_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (failedUpdate.error) {
				throw new Error(
					`dispatchCampaign: mark recipient ${recipient.id} failed: ${failedUpdate.error.message}; original error: ${errorMessage}`,
				);
			}

			failed++;
		}
	}

	// 5. Check if queued recipients remain.
	const { count: remainingQueuedCount, error: remainingQueuedError } =
		await admin
			.from("campaign_recipients")
			.select("id", { count: "exact", head: true })
			.eq("campaign_id", campaignId)
			.eq("workspace_id", campaign.workspace_id)
			.eq("status", "queued");
	if (remainingQueuedError) {
		throw new Error(
			`dispatchCampaign: count remaining queued recipients: ${remainingQueuedError.message}`,
		);
	}

	const remainingQueued = remainingQueuedCount ?? 0;
	if (remainingQueued > 0) {
		const lastClaimedRecipientId = recipients[recipients.length - 1]?.id;
		await queueOutboxJobInSupabase(
			admin,
			{
				channelId: campaign.channel_id,
				jobType: "campaign.dispatch",
				priority: 35,
				dedupeKey: lastClaimedRecipientId
					? CAMPAIGN_DISPATCH_BATCH_DEDUPE_KEY(
							campaignId,
							lastClaimedRecipientId,
						)
					: CAMPAIGN_DISPATCH_DEDUPE_KEY(campaignId),
				payload: {
					campaignId,
					previousBatchLastRecipientId: lastClaimedRecipientId,
				} as unknown as Json,
			},
			campaign.workspace_id,
		);
		return { dispatched, failed, skipped, total };
	}

	const completeResult = await admin
		.from("campaigns")
		.update({ status: "completed" })
		.eq("id", campaignId)
		.eq("workspace_id", campaign.workspace_id);
	if (completeResult.error) {
		throw new Error(
			`dispatchCampaign: mark campaign completed: ${completeResult.error.message}`,
		);
	}

	return { dispatched, failed, skipped, total };
};
