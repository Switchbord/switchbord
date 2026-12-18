import {
	type Campaign,
	type CampaignAudienceDefinition,
	type CampaignMetadataV1,
	type CampaignResponseRoute,
	type CampaignResponseRouteAction,
	type CampaignTemplateVariable,
	campaignMetadataV1Schema,
	campaignTemplateVariableSchema,
	FUTURA_CAMPAIGN_RESPONSE_BUTTON_IDS,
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
import { OUTBOX_PRIORITY } from "../outbox-priorities";
import type { MessageStatus } from "../status-reconciliation";
import { shouldProgressStatus } from "../status-reconciliation";
import {
	evaluateCampaignLaunchGuard,
	getLatestCampaignSafetyAuditFromSupabase,
} from "./campaign-safety-audits";
import { recordConsentEventInSupabase } from "./consent";
import {
	appendOutboundMessageInSupabase,
	insertAuditLog,
	queueOutboxJobInSupabase,
} from "./messages";
import {
	isOutboxDoorbellEnabled,
	OUTBOX_DOORBELL_JOB_COLUMNS,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";
import { buildSegmentQuery } from "./segment-builder";
import { expectData, extractPayloadRecord, nowIso } from "./shared";
import { resolveTemplateVersionForTemplate } from "./template-send-attribution";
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
> & { readonly auto_archive_after_hours?: number | null };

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
	readonly templateId?: string;
	readonly templateName?: string;
	readonly locale?: string;
	readonly variables: readonly CampaignTemplateVariable[];
	readonly runtimeComponents?: readonly TemplateComponent[];
	readonly sourceFirstNameColumn?: string;
};

type CampaignLaunchPreflightResult = {
	readonly queuedRecipientCount: number;
	readonly dispatchScheduledAt?: string;
};

export type CampaignLaunchOptions = {
	readonly expectedQueuedRecipientCount?: number;
	readonly source?: "operator" | "system";
	// BORD-700: when true, refuse launch unless the latest completed campaign
	// safety preflight audit (BORD-701) for this campaign passes — zero hard
	// blocks AND a recipient_set_hash matching the live queued set. Opt-in so
	// existing non-GB flows are unaffected; GB campaigns set this (or it is
	// derived from campaign metadata launchSafety.requireSafetyPreflight).
	readonly requireSafetyPreflight?: boolean;
};

export type CampaignMaterializationPreviewSample = {
	readonly contactId: string;
	readonly name: string | null;
	readonly phoneE164: string | null;
	readonly locale: string | null;
	readonly consentState: string | null;
	readonly subscriberStatus: string | null;
	readonly templateName: string | null;
	readonly templateLocale: string | null;
	readonly templateComponents: readonly TemplateComponent[];
	readonly renderedBody: string;
};

export type CampaignMaterializationPreviewResult = {
	readonly eligibleCount: number;
	readonly suppressedCount: number;
	readonly invalidCount: number;
	readonly duplicateCount: number;
	readonly queuedRecipientCount: number;
	readonly sampleRecipients: readonly CampaignMaterializationPreviewSample[];
};

type ClaimedCampaignRecipient = Row<"campaign_recipients">;

type CampaignContactPersonalization = Pick<
	Row<"contacts">,
	"consent_state" | "id" | "metadata" | "name"
>;

type CampaignRecipientPersonalization = {
	readonly id?: string;
	readonly metadata?: Json;
};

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

const parseRuntimeTemplateComponents = (
	value: unknown,
): readonly TemplateComponent[] | undefined => {
	if (!Array.isArray(value)) {
		return undefined;
	}

	const components = value.flatMap((component): TemplateComponent[] => {
		const record = asRecord(component);
		const type = nonEmptyString(record?.type);
		if (
			!record ||
			!["header", "body", "footer", "button"].includes(type ?? "")
		) {
			return [];
		}
		const templateComponent: TemplateComponent = {
			type: type as TemplateComponent["type"],
			...(nonEmptyString(record.sub_type)
				? {
						sub_type: nonEmptyString(
							record.sub_type,
						) as TemplateComponent["sub_type"],
					}
				: {}),
			...(typeof record.index === "number"
				? { index: record.index }
				: typeof record.index === "string"
					? { index: Number.parseInt(record.index, 10) }
					: {}),
			...(Array.isArray(record.parameters)
				? {
						parameters: record.parameters as TemplateComponent["parameters"],
					}
				: {}),
		};
		return [templateComponent];
	});

	return components.length > 0 ? components : undefined;
};

const extractTemplateBindingForDispatch = (
	metadata: Json,
): CampaignTemplateBindingForDispatch | undefined => {
	const parsedBinding = parseCampaignMetadata(metadata)?.templateBinding;
	if (parsedBinding) {
		return {
			...parsedBinding,
			runtimeComponents: parseRuntimeTemplateComponents(
				parsedBinding.runtimeComponents,
			),
		};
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
		templateId: nonEmptyString(rawBinding.templateId),
		templateName: nonEmptyString(rawBinding.templateName),
		locale: nonEmptyString(rawBinding.locale),
		variables,
		runtimeComponents: parseRuntimeTemplateComponents(
			rawBinding.runtimeComponents,
		),
		sourceFirstNameColumn: nonEmptyString(rawBinding.sourceFirstNameColumn),
	};
};

const resolveContactName = (
	contact: CampaignContactPersonalization | undefined,
): string | undefined => nonEmptyString(contact?.name);

const resolveContactFirstName = (
	contact: CampaignContactPersonalization | undefined,
	recipient?: CampaignRecipientPersonalization,
): string | undefined => {
	const recipientMetadata = asRecord(recipient?.metadata);
	const stagedFirstName =
		nonEmptyString(recipientMetadata?.firstName) ??
		nonEmptyString(recipientMetadata?.first_name);
	if (stagedFirstName) {
		return stagedFirstName;
	}

	const contactMetadata = asRecord(contact?.metadata);
	const explicitFirstName =
		nonEmptyString(contactMetadata?.first_name) ??
		nonEmptyString(contactMetadata?.firstName);
	if (explicitFirstName) {
		return explicitFirstName;
	}

	const name = resolveContactName(contact);
	return name?.split(/\s+/)[0];
};

const resolveCampaignTemplateVariableText = (
	variable: CampaignTemplateVariable,
	contact: CampaignContactPersonalization | undefined,
	recipient: CampaignRecipientPersonalization | undefined,
	strict: boolean,
): string => {
	const value =
		variable.source === "literal"
			? nonEmptyString(variable.value)
			: variable.source === "contact.name"
				? resolveContactName(contact)
				: resolveContactFirstName(contact, recipient);
	const text = value ?? nonEmptyString(variable.fallback);
	// Do not change already-armed, externally staged campaigns in this slice.
	if (!strict) return text ?? DEFAULT_TEMPLATE_VARIABLE_FALLBACK;
	if (!text) throw new Error("campaign_variable_missing");
	if (/[{}\r\n]/.test(text) || text.includes(String.fromCharCode(9))) {
		throw new Error("campaign_variable_invalid");
	}
	return text;
};

export const buildCampaignTemplateComponents = (
	variables: readonly CampaignTemplateVariable[],
	contact: CampaignContactPersonalization | undefined,
	options: {
		readonly recipient?: CampaignRecipientPersonalization;
		readonly strict?: boolean;
		readonly runtimeComponents?: readonly TemplateComponent[];
	} = {},
): readonly TemplateComponent[] => {
	const bodyVariables = variables
		.filter((variable) => variable.component === "body")
		.sort((left, right) => left.index - right.index);

	const components = [...(options.runtimeComponents ?? [])];

	if (bodyVariables.length > 0) {
		components.push({
			type: "body",
			parameters: bodyVariables.map((variable) => ({
				type: "text" as const,
				text: resolveCampaignTemplateVariableText(
					variable,
					contact,
					options.recipient,
					options.strict === true,
				),
			})),
		});
	}

	return components;
};

const extractTemplateBodyTextFromComponents = (
	components: Json,
): string | undefined => {
	if (!Array.isArray(components)) {
		return undefined;
	}
	for (const component of components) {
		const record = asRecord(component);
		if (!record) continue;
		const type = nonEmptyString(record.type)?.toLowerCase();
		if (type !== "body") continue;
		return nonEmptyString(record.text);
	}
	return undefined;
};

// External campaigns can have their own staged per-recipient components and
// no audience definition. The guarded UI must never reinterpret these as a GUI draft.
const requiresCheckedRender = (metadata: Json) => {
	const raw = asRecord(metadata);
	return (
		raw?.audienceDefinition != null &&
		asRecord(raw.launchSafety)?.requireRenderedBodySanityCheck === true
	);
};

const createCampaignRenderer = (
	template: CampaignDispatchTemplateRow | null,
	binding: CampaignTemplateBindingForDispatch | undefined,
	strict: boolean,
) => {
	const definition = extractTemplateBodyTextFromComponents(
		template?.components ?? null,
	);
	const variables = binding?.variables ?? [];
	const runtimeComponents = binding?.runtimeComponents;
	const preview = nonEmptyString(template?.preview);
	const body = strict ? definition : (preview ?? definition);
	if (strict) {
		if (
			!definition ||
			!binding ||
			!template ||
			template.status !== "approved" ||
			binding.templateId !== template.id ||
			binding.locale !== template.locale ||
			(binding.templateName !== undefined &&
				binding.templateName !== template.name)
		) {
			throw new Error("campaign_template_definition_mismatch");
		}
		// Numbered slots may repeat in the copy, but each must have exactly one binding.
		const slots = new Set(
			Array.from(
				definition.matchAll(/\{\{\s*([1-9]\d*)\s*\}\}/g),
				(m) => Number(m[1]) - 1,
			),
		);
		const indexes = new Set(variables.map((v) => v.index));
		if (
			runtimeComponents?.some((c) => c.type === "body") ||
			slots.size !== variables.length ||
			indexes.size !== variables.length ||
			variables.some((_, i) => !slots.has(i) || !indexes.has(i))
		) {
			throw new Error("campaign_template_slot_mismatch");
		}
	}
	return (
		contact: CampaignContactPersonalization | undefined,
		recipient?: CampaignRecipientPersonalization,
	) => {
		const templateComponents = buildCampaignTemplateComponents(
			variables,
			contact,
			{ runtimeComponents, recipient, strict },
		);
		const parameters = templateComponents.find(
			(c) => c.type === "body",
		)?.parameters;
		// A callback treats $&, $1 and $$ as literal text. A single pass cannot
		// reinterpret a recipient value as another placeholder.
		const renderedBody = (body ?? "").replace(
			/\{\{\s*([1-9]\d*)\s*\}\}/g,
			(token, index: string) => {
				const parameter = parameters?.[Number(index) - 1];
				return parameter ? (nonEmptyString(parameter.text) ?? "") : token;
			},
		);
		if (strict && /[{}]/.test(renderedBody))
			throw new Error("campaign_template_render_invalid");
		return { templateComponents, renderedBody };
	};
};

export const mapCampaignRowToDomain = (
	campaign: CampaignRowForDomain,
	options: {
		readonly deliveredCount?: number;
		readonly failedCount?: number;
		readonly queuedCount?: number;
		readonly readCount?: number;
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
	queuedCount: options.queuedCount,
	sentCount: options.sentCount ?? 0,
	deliveredCount: options.deliveredCount ?? 0,
	readCount: options.readCount ?? 0,
	failedCount: options.failedCount ?? 0,
	metadata: parseCampaignMetadata(campaign.metadata),
	autoArchiveAfterHours: campaign.auto_archive_after_hours ?? null,
});

type CampaignDeliveryCounts = {
	readonly queued: number;
	readonly sent: number;
	readonly delivered: number;
	readonly read: number;
	readonly failed: number;
};

type CampaignRecipientStatusRow = Pick<
	Row<"campaign_recipients">,
	"campaign_id" | "status"
>;

const emptyCampaignDeliveryCounts = (): CampaignDeliveryCounts => ({
	queued: 0,
	sent: 0,
	delivered: 0,
	read: 0,
	failed: 0,
});

const accumulateCampaignDeliveryStatus = (
	current: CampaignDeliveryCounts,
	status: Row<"campaign_recipients">["status"],
): CampaignDeliveryCounts => ({
	queued: current.queued + (status === "queued" ? 1 : 0),
	sent:
		current.sent +
		(status === "accepted" ||
		status === "sent" ||
		status === "delivered" ||
		status === "read"
			? 1
			: 0),
	delivered:
		current.delivered + (status === "delivered" || status === "read" ? 1 : 0),
	read: current.read + (status === "read" ? 1 : 0),
	failed: current.failed + (status === "failed" ? 1 : 0),
});

const addCampaignRecipientStatusToMap = (
	stats: Map<string, CampaignDeliveryCounts>,
	recipient: CampaignRecipientStatusRow,
) => {
	stats.set(
		recipient.campaign_id,
		accumulateCampaignDeliveryStatus(
			stats.get(recipient.campaign_id) ?? emptyCampaignDeliveryCounts(),
			recipient.status,
		),
	);
};

const CAMPAIGN_RECIPIENT_STATS_PAGE_SIZE = 1000;

const fetchCampaignRecipientStats = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignIds: readonly string[],
): Promise<Map<string, CampaignDeliveryCounts>> => {
	const stats = new Map<string, CampaignDeliveryCounts>();
	if (campaignIds.length === 0) return stats;

	let offset = 0;
	while (true) {
		const recipientsResult = await admin
			.from("campaign_recipients")
			.select("campaign_id, status")
			.eq("workspace_id", workspaceId)
			.in("campaign_id", campaignIds)
			.order("id", { ascending: true })
			.range(offset, offset + CAMPAIGN_RECIPIENT_STATS_PAGE_SIZE - 1);
		const recipients = expectData(
			recipientsResult.data,
			recipientsResult.error,
			"fetch campaign recipients",
		);

		for (const recipient of recipients) {
			addCampaignRecipientStatusToMap(stats, recipient);
		}

		if (recipients.length < CAMPAIGN_RECIPIENT_STATS_PAGE_SIZE) break;
		offset += CAMPAIGN_RECIPIENT_STATS_PAGE_SIZE;
	}

	return stats;
};

const fetchSingleCampaignRecipientStats = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignId: string,
): Promise<CampaignDeliveryCounts> => {
	const stats = await fetchCampaignRecipientStats(admin, workspaceId, [
		campaignId,
	]);
	return stats.get(campaignId) ?? emptyCampaignDeliveryCounts();
};

type CampaignRecipientStatus = Row<"campaign_recipients">["status"];

type CampaignRecipientMessageRef = Pick<Row<"messages">, "id" | "payload">;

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
	const patch: TablesUpdate<"campaign_recipients"> = {};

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

// ---------------------------------------------------------------------------
// BORD-429 / FUTURA-07: deterministic campaign response route executor
// ---------------------------------------------------------------------------

type CampaignRouteActionOutcome =
	| "acknowledgement_queued"
	| "audit"
	| "consent_opt_out"
	| "conversation_archived"
	| "conversation_opened"
	| "conversation_tagged"
	| "contact_attribute_set"
	| "journey_queued"
	| "journey_unsupported"
	| "responder_draft_queued"
	| "tagged";

export type CampaignResponseRouteResult =
	| {
			readonly handled: true;
			readonly buttonId: string;
			readonly campaignId: string;
			readonly campaignRecipientId: string;
			readonly duplicate: boolean;
			readonly actions: readonly CampaignRouteActionOutcome[];
	  }
	| {
			readonly handled: false;
			readonly reason:
				| "unknown_button"
				| "unknown_source"
				| "no_response_route"
				| "contact_mismatch"
				| "not_first_response";
			readonly buttonId?: string;
	  };

type CampaignRouteInput = {
	readonly contactId: string;
	readonly channelId?: string | null;
	readonly conversationId?: string | null;
	readonly buttonId?: string | null;
	readonly buttonTitle?: string | null;
	readonly inboundMessageId: string;
	readonly providerMessageId?: string | null;
	readonly originProviderMessageId?: string | null;
	readonly campaignId?: string | null;
	readonly campaignRecipientId?: string | null;
};

type ResolvedCampaignRouteSource = {
	readonly campaign: Row<"campaigns">;
	readonly recipient: Row<"campaign_recipients">;
};

const isFuturaCampaignResponseButtonId = (buttonId: string): boolean =>
	(FUTURA_CAMPAIGN_RESPONSE_BUTTON_IDS as readonly string[]).includes(buttonId);

const routeActionTagLabel = (
	action: CampaignResponseRouteAction,
): string | null =>
	action.type === "tag_contact"
		? (nonEmptyString(action.tagLabel) ?? null)
		: null;

const routeActionConversationLabelName = (
	action: CampaignResponseRouteAction,
): string | null =>
	action.type === "tag_conversation"
		? (nonEmptyString(action.labelName) ?? null)
		: null;

const defaultCampaignResponseTagLabel = (buttonId: string): string | null => {
	switch (buttonId) {
		case "futura_not_booked":
			return "futura_not_booked";
		case "futura_already_booked":
			return "futura_already_booked";
		default:
			return null;
	}
};

const readCampaignRecipientMetadata = (
	recipient: Row<"campaign_recipients">,
): Record<string, unknown> =>
	(asRecord(
		(recipient as Row<"campaign_recipients"> & { metadata?: Json }).metadata,
	) ?? {}) as Record<string, unknown>;

const isRetryableCampaignResponseMetadata = (
	response: Record<string, unknown> | null,
): boolean =>
	response?.routeActionStatus === "failed" ||
	response?.routeActionStatus === "pending";

const isCampaignRecipientResponseDuplicate = (
	recipient: Row<"campaign_recipients">,
	inboundMessageId: string,
): boolean => {
	const response = asRecord(readCampaignRecipientMetadata(recipient).response);
	if (response?.inboundMessageId === inboundMessageId) {
		return !isRetryableCampaignResponseMetadata(response);
	}
	const recipientWithResponse = recipient as Row<"campaign_recipients"> & {
		responded_at?: string | null;
		response_inbound_message_id?: string | null;
	};
	return recipientWithResponse.response_inbound_message_id === inboundMessageId;
};

const isRetryableSameInboundCampaignResponse = (
	recipient: Row<"campaign_recipients">,
	inboundMessageId: string,
): boolean => {
	const response = asRecord(readCampaignRecipientMetadata(recipient).response);
	return (
		response?.inboundMessageId === inboundMessageId &&
		isRetryableCampaignResponseMetadata(response)
	);
};

const campaignRecipientHasRecordedResponse = (
	recipient: Row<"campaign_recipients">,
): boolean => {
	const response = asRecord(readCampaignRecipientMetadata(recipient).response);
	if (response && !isRetryableCampaignResponseMetadata(response)) {
		return true;
	}
	const recipientWithResponse = recipient as Row<"campaign_recipients"> & {
		responded_at?: string | null;
		response_button_id?: string | null;
		response_inbound_message_id?: string | null;
	};
	return Boolean(
		recipientWithResponse.responded_at ||
			recipientWithResponse.response_button_id ||
			recipientWithResponse.response_inbound_message_id,
	);
};

type CampaignRecipientResponseClaim = {
	readonly respondedAt: string;
	readonly metadata: Record<string, unknown>;
	readonly responseMetadata: Record<string, unknown>;
};

const buildCampaignRecipientResponseMetadata = (
	currentMetadata: Record<string, unknown>,
	responseMetadata: Record<string, unknown>,
): Record<string, unknown> => {
	const existingResponses = Array.isArray(currentMetadata.responses)
		? (currentMetadata.responses as unknown[]).filter(
				(response) =>
					asRecord(response)?.inboundMessageId !==
					responseMetadata.inboundMessageId,
			)
		: [];
	return {
		...currentMetadata,
		response: responseMetadata,
		responses: [...existingResponses, responseMetadata],
	};
};

const claimCampaignRecipientFirstResponse = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly campaignId: string;
		readonly campaignRecipientId: string;
		readonly currentMetadata: Record<string, unknown>;
		readonly buttonId: string;
		readonly buttonTitle?: string | null;
		readonly inboundMessageId: string;
		readonly providerMessageId?: string | null;
		readonly routeLabel: string;
	},
): Promise<CampaignRecipientResponseClaim | null> => {
	const respondedAt = nowIso();
	const responseMetadata = {
		buttonId: input.buttonId,
		buttonTitle: input.buttonTitle ?? input.routeLabel,
		inboundMessageId: input.inboundMessageId,
		providerMessageId: input.providerMessageId ?? null,
		respondedAt,
		routeLabel: input.routeLabel,
		routeActionStatus: "pending",
	};
	const metadata = buildCampaignRecipientResponseMetadata(
		input.currentMetadata,
		responseMetadata,
	);
	// biome-ignore lint/suspicious/noExplicitAny: FUTURA-07 response columns are in migration before generated types are refreshed.
	const responseUpdate = await (admin as any)
		.from("campaign_recipients")
		.update({
			metadata: metadata as Json,
			responded_at: respondedAt,
			response_button_id: input.buttonId,
			response_button_title: input.buttonTitle ?? input.routeLabel,
			response_inbound_message_id: input.inboundMessageId,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("campaign_id", input.campaignId)
		.eq("id", input.campaignRecipientId)
		.is("responded_at", null)
		.is("response_inbound_message_id", null)
		.select("id");
	if (responseUpdate.error) {
		throw new Error(
			`claim campaign response ${input.campaignRecipientId}: ${responseUpdate.error.message}`,
		);
	}
	if (!Array.isArray(responseUpdate.data) || responseUpdate.data.length === 0) {
		return null;
	}
	return { respondedAt, metadata, responseMetadata };
};

const markCampaignRecipientRouteActionStatus = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly campaignId: string;
		readonly campaignRecipientId: string;
		readonly metadata: Record<string, unknown>;
		readonly responseMetadata: Record<string, unknown>;
		readonly status: "failed" | "succeeded";
		readonly actions?: readonly CampaignRouteActionOutcome[];
		readonly error?: string;
	},
): Promise<void> => {
	const nextResponseMetadata = {
		...input.responseMetadata,
		routeActionStatus: input.status,
		...(input.actions ? { routeActions: [...input.actions] } : {}),
		...(input.error ? { routeActionError: input.error } : {}),
		updatedAt: nowIso(),
	};
	const metadata = buildCampaignRecipientResponseMetadata(
		input.metadata,
		nextResponseMetadata,
	);
	// biome-ignore lint/suspicious/noExplicitAny: FUTURA-07 response metadata column is in migration before generated types are refreshed.
	const update = await (admin as any)
		.from("campaign_recipients")
		.update({ metadata: metadata as Json })
		.eq("workspace_id", input.workspaceId)
		.eq("campaign_id", input.campaignId)
		.eq("id", input.campaignRecipientId);
	if (update.error) {
		throw new Error(
			`mark campaign response ${input.campaignRecipientId} ${input.status}: ${update.error.message}`,
		);
	}
};

const resolveCampaignRouteSourceFromRecipient = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: Pick<
		CampaignRouteInput,
		"campaignId" | "campaignRecipientId" | "contactId"
	>,
): Promise<ResolvedCampaignRouteSource | null> => {
	if (!input.campaignId || !input.campaignRecipientId) return null;

	const recipientResult = await admin
		.from("campaign_recipients")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", input.campaignRecipientId)
		.eq("campaign_id", input.campaignId)
		.maybeSingle();
	if (recipientResult.error) {
		throw new Error(
			`load campaign recipient ${input.campaignRecipientId}: ${recipientResult.error.message}`,
		);
	}
	const recipient = recipientResult.data;
	if (!recipient) return null;
	if (recipient.contact_id !== input.contactId) return null;

	const campaignResult = await admin
		.from("campaigns")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", input.campaignId)
		.maybeSingle();
	if (campaignResult.error) {
		throw new Error(
			`load campaign ${input.campaignId}: ${campaignResult.error.message}`,
		);
	}
	return campaignResult.data
		? { campaign: campaignResult.data, recipient }
		: null;
};

const resolveCampaignRouteSourceFromMessage = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: Pick<
		CampaignRouteInput,
		| "campaignId"
		| "campaignRecipientId"
		| "contactId"
		| "originProviderMessageId"
	>,
): Promise<ResolvedCampaignRouteSource | null> => {
	if (!input.originProviderMessageId) return null;

	const messageResult = await admin
		.from("messages")
		.select("id, contact_id, payload")
		.eq("workspace_id", workspaceId)
		.eq("provider_message_id", input.originProviderMessageId)
		.maybeSingle();
	if (messageResult.error) {
		throw new Error(
			`load origin campaign message ${input.originProviderMessageId}: ${messageResult.error.message}`,
		);
	}
	const originMessage = messageResult.data;
	if (!originMessage || originMessage.contact_id !== input.contactId)
		return null;

	const payload = extractPayloadRecord(originMessage.payload);
	const campaignId =
		nonEmptyString(payload?.campaignId) ?? nonEmptyString(input.campaignId);
	const campaignRecipientId =
		nonEmptyString(payload?.campaignRecipientId) ??
		nonEmptyString(input.campaignRecipientId);
	if (!campaignId || !campaignRecipientId) return null;

	return resolveCampaignRouteSourceFromRecipient(admin, workspaceId, {
		campaignId,
		campaignRecipientId,
		contactId: input.contactId,
	});
};

const resolveCampaignRouteSource = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: CampaignRouteInput,
): Promise<ResolvedCampaignRouteSource | null> =>
	(await resolveCampaignRouteSourceFromMessage(admin, workspaceId, input)) ??
	(await resolveCampaignRouteSourceFromRecipient(admin, workspaceId, input));

const linkContactTagForCampaignRoute = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly tagId: string;
		readonly auditEntityId?: string | null;
	},
): Promise<boolean> => {
	const tagResult = await admin
		.from("tags")
		.select("id, workspace_id")
		.eq("id", input.tagId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (tagResult.error) {
		throw new Error(
			`load configured campaign response tag ${input.tagId}: ${tagResult.error.message}`,
		);
	}
	if (!tagResult.data) {
		await insertAuditLog(admin, {
			workspaceId: input.workspaceId,
			actorType: "system",
			action: "campaign.response.tag_workspace_mismatch",
			entityType: input.auditEntityId ? "campaign_recipient" : "contact",
			entityId: input.auditEntityId ?? input.contactId,
			summary: `Skipped configured campaign response tag ${input.tagId}; tag was not found in workspace ${input.workspaceId}.`,
		});
		return false;
	}

	const linkResult = await admin
		.from("contact_tag_links")
		.upsert([{ contact_id: input.contactId, tag_id: input.tagId }], {
			onConflict: "contact_id,tag_id",
			ignoreDuplicates: true,
		});
	if (linkResult.error) {
		throw new Error(
			`link campaign response tag ${input.tagId}: ${linkResult.error.message}`,
		);
	}
	return true;
};

const ensureContactTagForCampaignRoute = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
	label: string,
	auditEntityId?: string | null,
): Promise<string | null> => {
	const normalizedLabel = nonEmptyString(label);
	if (!normalizedLabel) return null;

	const upsertResult = await admin.from("tags").upsert(
		[
			{
				workspace_id: workspaceId,
				label: normalizedLabel,
				tone: "neutral",
			},
		],
		{ onConflict: "workspace_id,label", ignoreDuplicates: true },
	);
	if (upsertResult.error) {
		throw new Error(
			`ensure campaign response tag ${normalizedLabel}: ${upsertResult.error.message}`,
		);
	}

	const tagResult = await admin
		.from("tags")
		.select("id")
		.eq("workspace_id", workspaceId)
		.eq("label", normalizedLabel)
		.maybeSingle();
	if (tagResult.error) {
		throw new Error(
			`load campaign response tag ${normalizedLabel}: ${tagResult.error.message}`,
		);
	}
	const tagId =
		typeof tagResult.data?.id === "string" ? tagResult.data.id : null;
	if (!tagId) return null;

	const linked = await linkContactTagForCampaignRoute(admin, {
		workspaceId,
		contactId,
		tagId,
		auditEntityId,
	});
	return linked ? tagId : null;
};

const linkConversationLabelForCampaignRoute = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId?: string | null;
		readonly contactId: string;
		readonly labelId: string;
		readonly auditEntityId?: string | null;
	},
): Promise<boolean> => {
	if (!input.conversationId) return false;
	const conversationResult = await admin
		.from("conversations")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("contact_id", input.contactId)
		.eq("id", input.conversationId)
		.maybeSingle();
	if (conversationResult.error) {
		throw new Error(
			`load campaign response conversation ${input.conversationId}: ${conversationResult.error.message}`,
		);
	}
	if (!conversationResult.data) {
		await insertAuditLog(admin, {
			workspaceId: input.workspaceId,
			actorType: "system",
			action: "campaign.response.conversation_workspace_mismatch",
			entityType: input.auditEntityId ? "campaign_recipient" : "conversation",
			entityId: input.auditEntityId ?? input.conversationId,
			summary: `Skipped campaign response conversation label; conversation ${input.conversationId} was not found for contact ${input.contactId} in workspace ${input.workspaceId}.`,
		});
		return false;
	}
	// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
	const labelResult = await (admin as any)
		.from("conversation_labels")
		.select("id, workspace_id")
		.eq("id", input.labelId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (labelResult.error) {
		throw new Error(
			`load campaign response conversation label ${input.labelId}: ${labelResult.error.message}`,
		);
	}
	if (!labelResult.data) {
		await insertAuditLog(admin, {
			workspaceId: input.workspaceId,
			actorType: "system",
			action: "campaign.response.conversation_label_workspace_mismatch",
			entityType: input.auditEntityId ? "campaign_recipient" : "conversation",
			entityId: input.auditEntityId ?? input.conversationId,
			summary: `Skipped configured campaign response conversation label ${input.labelId}; label was not found in workspace ${input.workspaceId}.`,
		});
		return false;
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_label_links generated types may lag in deployments.
	const linkResult = await (admin as any)
		.from("conversation_label_links")
		.upsert(
			[{ conversation_id: input.conversationId, label_id: input.labelId }],
			{ onConflict: "conversation_id,label_id", ignoreDuplicates: true },
		);
	if (linkResult.error) {
		throw new Error(
			`link campaign response conversation label ${input.labelId}: ${linkResult.error.message}`,
		);
	}
	return true;
};

const ensureConversationLabelForCampaignRoute = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string | null | undefined,
	contactId: string,
	name: string,
	auditEntityId?: string | null,
): Promise<string | null> => {
	if (!conversationId) return null;
	const normalizedName = nonEmptyString(name);
	if (!normalizedName) return null;

	// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
	const upsertResult = await (admin as any).from("conversation_labels").upsert(
		[
			{
				workspace_id: workspaceId,
				name: normalizedName,
				color: "#6366f1",
				// Campaign tag_conversation labels are machine-generated; keep them
				// out of the /inbox filter pane (still rendered as badges).
				source: "system",
			},
		],
		{ onConflict: "workspace_id,name", ignoreDuplicates: true },
	);
	if (upsertResult.error) {
		throw new Error(
			`ensure campaign response conversation label ${normalizedName}: ${upsertResult.error.message}`,
		);
	}

	// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
	const labelResult = await (admin as any)
		.from("conversation_labels")
		.select("id")
		.eq("workspace_id", workspaceId)
		.eq("name", normalizedName)
		.maybeSingle();
	if (labelResult.error) {
		throw new Error(
			`load campaign response conversation label ${normalizedName}: ${labelResult.error.message}`,
		);
	}
	const labelId =
		typeof labelResult.data?.id === "string" ? labelResult.data.id : null;
	if (!labelId) return null;
	const linked = await linkConversationLabelForCampaignRoute(admin, {
		workspaceId,
		conversationId,
		contactId,
		labelId,
		auditEntityId,
	});
	return linked ? labelId : null;
};

const updateCampaignResponseConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId?: string | null;
		readonly contactId: string;
		readonly channelId?: string | null;
		readonly buttonId: string;
		readonly buttonTitle?: string | null;
		readonly inboundMessageId: string;
		readonly queue?: string | null;
		readonly assigneeId?: string | null;
	},
): Promise<"audit" | "conversation_opened"> => {
	const routeMetadata = {
		campaignResponseRoute: {
			buttonId: input.buttonId,
			buttonTitle: input.buttonTitle ?? null,
			inboundMessageId: input.inboundMessageId,
			openedAt: nowIso(),
		},
	};

	if (input.conversationId) {
		const conversationResult = await admin
			.from("conversations")
			.select("metadata")
			.eq("workspace_id", input.workspaceId)
			.eq("id", input.conversationId)
			.eq("contact_id", input.contactId)
			.maybeSingle();
		if (conversationResult.error) {
			throw new Error(
				`load campaign response conversation ${input.conversationId}: ${conversationResult.error.message}`,
			);
		}
		const existingMetadata = asRecord(conversationResult.data?.metadata) ?? {};
		const conversationUpdate = await admin
			.from("conversations")
			.update({
				status: "open",
				queue: input.queue ?? "sales",
				...(input.assigneeId ? { assignee_user_id: input.assigneeId } : {}),
				metadata: {
					...existingMetadata,
					...routeMetadata,
				} as Json,
				updated_at: nowIso(),
			})
			.eq("workspace_id", input.workspaceId)
			.eq("id", input.conversationId)
			.eq("contact_id", input.contactId);
		if (conversationUpdate.error) {
			throw new Error(
				`open campaign response conversation ${input.conversationId}: ${conversationUpdate.error.message}`,
			);
		}
		return "conversation_opened";
	}

	if (!input.channelId) {
		return "audit";
	}

	const insertResult = await admin.from("conversations").insert({
		workspace_id: input.workspaceId,
		channel_id: input.channelId,
		contact_id: input.contactId,
		subject: "",
		queue: input.queue ?? "sales",
		status: "open",
		...(input.assigneeId ? { assignee_user_id: input.assigneeId } : {}),
		metadata: routeMetadata as unknown as Json,
		last_message_at: nowIso(),
	});
	if (insertResult.error) {
		throw new Error(
			`create campaign response conversation for contact ${input.contactId}: ${insertResult.error.message}`,
		);
	}
	return "conversation_opened";
};

const resolveConfiguredJourneyForCampaignResponse = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly journeyId?: string | null;
		readonly journeyKey?: string | null;
	},
): Promise<{ readonly id: string }> => {
	const journeyId = nonEmptyString(input.journeyId);
	const journeyKey = nonEmptyString(input.journeyKey);
	if (!journeyId && !journeyKey) {
		throw new Error(
			"campaign response start_journey requires journeyId or journeyKey",
		);
	}

	let journeyQuery = admin
		.from("journeys")
		.select("id, status, last_published_at, definition")
		.eq("workspace_id", input.workspaceId);
	if (journeyId) {
		journeyQuery = journeyQuery.eq("id", journeyId);
	}

	const journeyResult = journeyId
		? await journeyQuery.maybeSingle()
		: await journeyQuery;
	if (journeyResult.error) {
		throw new Error(
			`load campaign response journey ${journeyId ?? journeyKey}: ${journeyResult.error.message}`,
		);
	}
	const journeyCandidates = (
		Array.isArray(journeyResult.data)
			? journeyResult.data
			: [journeyResult.data]
	).filter(Boolean) as Array<
		Pick<
			Row<"journeys">,
			"definition" | "id" | "last_published_at" | "status"
		> & { key?: string | null }
	>;
	const journey = journeyId
		? (journeyCandidates[0] ?? null)
		: (journeyCandidates.find((candidate) => {
				const definition = asRecord(candidate.definition);
				return (
					candidate.key === journeyKey ||
					definition?.key === journeyKey ||
					asRecord(definition?.metadata)?.key === journeyKey
				);
			}) ?? null);
	if (!journey) {
		throw new Error(
			`campaign response journey ${journeyId ?? journeyKey} not found in workspace ${input.workspaceId}`,
		);
	}
	if (journey.status !== "published" && journey.status !== "active") {
		throw new Error(
			`campaign response journey ${journey.id} is not active/published`,
		);
	}
	if (journey.status === "published" && !journey.last_published_at) {
		throw new Error(
			`campaign response journey ${journey.id} is published without last_published_at`,
		);
	}

	const versionResult = await admin
		.from("journey_versions")
		.select("id")
		.eq("journey_id", journey.id)
		.order("version_number", { ascending: false })
		.limit(1);
	if (versionResult.error) {
		throw new Error(
			`load campaign response journey version ${journey.id}: ${versionResult.error.message}`,
		);
	}
	if ((versionResult.data ?? []).length === 0) {
		throw new Error(
			`campaign response journey ${journey.id} has no published journey_version`,
		);
	}

	return { id: journey.id };
};

const CAMPAIGN_RESPONSE_START_JOURNEY_DEDUPE_KEY = (
	campaignRecipientId: string,
	buttonId: string,
	journeyId: string,
): string =>
	`campaign-response:start-journey:${campaignRecipientId}:${buttonId}:${journeyId}`;

const queueCampaignResponseStartJourney = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly channelId?: string | null;
		readonly campaignId: string;
		readonly campaignRecipientId: string;
		readonly buttonId: string;
		readonly inboundMessageId: string;
		readonly action: Extract<
			CampaignResponseRouteAction,
			{ readonly type: "start_journey" }
		>;
	},
): Promise<void> => {
	const journey = await resolveConfiguredJourneyForCampaignResponse(admin, {
		workspaceId: input.workspaceId,
		journeyId: input.action.journeyId,
		journeyKey: input.action.journeyKey,
	});

	await queueCampaignOutboxJobIdempotentlyInSupabase(
		admin,
		{
			channelId: input.channelId ?? null,
			jobType: "journey_trigger",
			priority: 45,
			dedupeKey: CAMPAIGN_RESPONSE_START_JOURNEY_DEDUPE_KEY(
				input.campaignRecipientId,
				input.buttonId,
				journey.id,
			),
			payload: {
				journeyId: journey.id,
				contactId: input.contactId,
				channelId: input.channelId ?? null,
				triggerContext: {
					source: "campaign_response",
					campaignId: input.campaignId,
					campaignRecipientId: input.campaignRecipientId,
					buttonId: input.buttonId,
					inboundMessageId: input.inboundMessageId,
				},
			} as unknown as Json,
		},
		input.workspaceId,
	);
};

const recordCampaignButtonOptOut = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly channelId?: string | null;
		readonly buttonId: string;
		readonly buttonTitle?: string | null;
		readonly inboundMessageId: string;
		readonly providerMessageId?: string | null;
		readonly campaignId?: string | null;
		readonly campaignRecipientId?: string | null;
		readonly reason?: string | null;
		readonly sourceResolution?: string;
	},
): Promise<void> => {
	const existingResult = await admin
		.from("consent_events")
		.select("id, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("contact_id", input.contactId)
		.eq("event_type", "opted_out")
		.eq("source", "campaign_button");
	if (existingResult.error) {
		throw new Error(
			`load existing campaign-button opt-out for ${input.contactId}: ${existingResult.error.message}`,
		);
	}
	const alreadyRecorded = (existingResult.data ?? []).some((event) => {
		const eventMetadata = asRecord(event.metadata);
		return (
			eventMetadata?.inboundMessageId === input.inboundMessageId ||
			(input.providerMessageId &&
				eventMetadata?.providerMessageId === input.providerMessageId)
		);
	});

	if (!alreadyRecorded) {
		await recordConsentEventInSupabase(admin, {
			workspaceId: input.workspaceId,
			contactId: input.contactId,
			channelId: input.channelId ?? null,
			eventType: "opted_out",
			source: "campaign_button",
			actor: "system",
			metadata: {
				buttonId: input.buttonId,
				buttonTitle: input.buttonTitle ?? null,
				campaignId: input.campaignId ?? null,
				campaignRecipientId: input.campaignRecipientId ?? null,
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId ?? null,
				reason: input.reason ?? "marketing_button",
				...(input.sourceResolution
					? { sourceResolution: input.sourceResolution }
					: {}),
			},
		});
	}

	// biome-ignore lint/suspicious/noExplicitAny: generated types may lag consent_state updates in deployed databases.
	const contactUpdate = await (admin as any)
		.from("contacts")
		.update({
			consent_state: "opted_out",
			subscriber_status: "unsubscribed",
			updated_at: nowIso(),
		})
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.contactId);
	if (contactUpdate.error) {
		throw new Error(
			`suppress campaign response contact ${input.contactId}: ${contactUpdate.error.message}`,
		);
	}
};

const archiveCampaignResponseConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly conversationId?: string | null;
		readonly campaignId: string;
		readonly campaignRecipientId: string;
		readonly buttonId: string;
		readonly buttonTitle?: string | null;
		readonly inboundMessageId: string;
		readonly reason?: string | null;
	},
): Promise<"audit" | "conversation_archived"> => {
	if (!input.conversationId) return "audit";
	const archivedAt = nowIso();
	const conversationResult = await admin
		.from("conversations")
		.select("metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.conversationId)
		.eq("contact_id", input.contactId)
		.maybeSingle();
	if (conversationResult.error) {
		throw new Error(
			`load campaign response archive conversation ${input.conversationId}: ${conversationResult.error.message}`,
		);
	}
	if (!conversationResult.data) return "audit";
	const metadata = asRecord(conversationResult.data.metadata) ?? {};
	const archiveMetadata = {
		...metadata,
		campaignResponseArchive: {
			archivedAt,
			buttonId: input.buttonId,
			buttonTitle: input.buttonTitle ?? null,
			campaignId: input.campaignId,
			campaignRecipientId: input.campaignRecipientId,
			inboundMessageId: input.inboundMessageId,
			reason: input.reason ?? "campaign_button_reply",
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: archive columns are pending generated types.
	const updateResult = await (admin as any)
		.from("conversations")
		.update({
			archived_at: archivedAt,
			closed_at: archivedAt,
			metadata: archiveMetadata as Json,
			status: "resolved",
			updated_at: archivedAt,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.conversationId)
		.eq("contact_id", input.contactId);
	if (updateResult.error) {
		throw new Error(
			`archive campaign response conversation ${input.conversationId}: ${updateResult.error.message}`,
		);
	}
	return "conversation_archived";
};

const sendCampaignResponseAcknowledgement = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId?: string | null;
		readonly campaignId: string;
		readonly campaignRecipientId: string;
		readonly buttonId: string;
		readonly inboundMessageId: string;
		readonly action: Extract<
			CampaignResponseRouteAction,
			{ readonly type: "send_acknowledgement" }
		>;
	},
): Promise<"audit" | "acknowledgement_queued"> => {
	if (!input.conversationId) return "audit";
	const message = await appendOutboundMessageInSupabase(
		admin,
		input.conversationId,
		{
			body: input.action.body,
			sendMode: "freeform",
			authorLabel: "Switchbord",
			allowUnsubscribedTransactionalAck: input.action.allowAfterOptOut === true,
			clientMessageId: `campaign-response-ack:${input.campaignRecipientId}:${input.buttonId}:${input.inboundMessageId}`,
		},
		input.workspaceId,
	);
	if (!message) return "audit";

	// Persist campaign-response context after the shared enqueue helper creates the
	// message, so dispatch remains unchanged but audit/debug payloads can explain
	// why the system sent this final acknowledgement.
	// biome-ignore lint/suspicious/noExplicitAny: payload JSON merge is a trusted system path.
	const updateResult = await (admin as any)
		.from("messages")
		.update({
			payload: {
				body: input.action.body,
				sendMode: "freeform",
				allowUnsubscribedTransactionalAck:
					input.action.allowAfterOptOut === true,
				campaignResponseAction: "send_acknowledgement",
				campaignId: input.campaignId,
				campaignRecipientId: input.campaignRecipientId,
				buttonId: input.buttonId,
				inboundMessageId: input.inboundMessageId,
			} as Json,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("id", message.id);
	if (updateResult.error) {
		throw new Error(
			`mark campaign response acknowledgement ${message.id}: ${updateResult.error.message}`,
		);
	}
	return "acknowledgement_queued";
};

const applyCampaignResponseRouteAction = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly channelId?: string | null;
		readonly conversationId?: string | null;
		readonly campaignId: string;
		readonly campaignRecipientId: string;
		readonly buttonId: string;
		readonly buttonTitle?: string | null;
		readonly inboundMessageId: string;
		readonly providerMessageId?: string | null;
		readonly action: CampaignResponseRouteAction;
	},
): Promise<CampaignRouteActionOutcome | null> => {
	switch (input.action.type) {
		case "tag_contact": {
			const tagId = input.action.tagId ?? null;
			const tagLabel = routeActionTagLabel(input.action);
			if (tagId) {
				const linked = await linkContactTagForCampaignRoute(admin, {
					workspaceId: input.workspaceId,
					contactId: input.contactId,
					tagId,
					auditEntityId: input.campaignRecipientId,
				});
				return linked ? "tagged" : "audit";
			}
			if (tagLabel) {
				const linkedTagId = await ensureContactTagForCampaignRoute(
					admin,
					input.workspaceId,
					input.contactId,
					tagLabel,
					input.campaignRecipientId,
				);
				return linkedTagId ? "tagged" : null;
			}
			return null;
		}
		case "tag_conversation": {
			const labelId = input.action.labelId ?? null;
			const labelName = routeActionConversationLabelName(input.action);
			if (labelId) {
				const linked = await linkConversationLabelForCampaignRoute(admin, {
					workspaceId: input.workspaceId,
					conversationId: input.conversationId,
					contactId: input.contactId,
					labelId,
					auditEntityId: input.campaignRecipientId,
				});
				return linked ? "conversation_tagged" : "audit";
			}
			if (labelName) {
				const linkedLabelId = await ensureConversationLabelForCampaignRoute(
					admin,
					input.workspaceId,
					input.conversationId,
					input.contactId,
					labelName,
					input.campaignRecipientId,
				);
				return linkedLabelId ? "conversation_tagged" : null;
			}
			return null;
		}
		case "open_conversation":
			return updateCampaignResponseConversation(admin, {
				workspaceId: input.workspaceId,
				conversationId: input.conversationId,
				contactId: input.contactId,
				channelId: input.channelId,
				buttonId: input.buttonId,
				buttonTitle: input.buttonTitle,
				inboundMessageId: input.inboundMessageId,
				queue: input.action.queue,
				assigneeId: input.action.assigneeId,
			});
		case "record_opt_out": {
			await recordCampaignButtonOptOut(admin, {
				workspaceId: input.workspaceId,
				contactId: input.contactId,
				channelId: input.channelId,
				buttonId: input.buttonId,
				buttonTitle: input.buttonTitle,
				campaignId: input.campaignId,
				campaignRecipientId: input.campaignRecipientId,
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId,
				reason: input.action.reason ?? "marketing_button",
			});
			return "consent_opt_out";
		}
		case "send_acknowledgement":
			return sendCampaignResponseAcknowledgement(admin, {
				workspaceId: input.workspaceId,
				conversationId: input.conversationId,
				campaignId: input.campaignId,
				campaignRecipientId: input.campaignRecipientId,
				buttonId: input.buttonId,
				inboundMessageId: input.inboundMessageId,
				action: input.action,
			});
		case "archive_conversation":
			return archiveCampaignResponseConversation(admin, {
				workspaceId: input.workspaceId,
				contactId: input.contactId,
				conversationId: input.conversationId,
				campaignId: input.campaignId,
				campaignRecipientId: input.campaignRecipientId,
				buttonId: input.buttonId,
				buttonTitle: input.buttonTitle,
				inboundMessageId: input.inboundMessageId,
				reason: input.action.reason,
			});
		case "set_contact_attribute": {
			const contactResult = await admin
				.from("contacts")
				.select("metadata")
				.eq("workspace_id", input.workspaceId)
				.eq("id", input.contactId)
				.maybeSingle();
			if (contactResult.error) {
				throw new Error(
					`load contact metadata ${input.contactId}: ${contactResult.error.message}`,
				);
			}
			const metadata = asRecord(contactResult.data?.metadata) ?? {};
			const updateResult = await admin
				.from("contacts")
				.update({
					metadata: {
						...metadata,
						[input.action.attribute]: input.action.value,
					} as Json,
					updated_at: nowIso(),
				} as unknown as Row<"contacts">)
				.eq("workspace_id", input.workspaceId)
				.eq("id", input.contactId);
			if (updateResult.error) {
				throw new Error(
					`set contact campaign response attribute: ${updateResult.error.message}`,
				);
			}
			return "contact_attribute_set";
		}
		case "start_journey":
			await queueCampaignResponseStartJourney(admin, {
				workspaceId: input.workspaceId,
				contactId: input.contactId,
				channelId: input.channelId,
				campaignId: input.campaignId,
				campaignRecipientId: input.campaignRecipientId,
				buttonId: input.buttonId,
				inboundMessageId: input.inboundMessageId,
				action: input.action,
			});
			return "journey_queued";
	}
};

const DEFAULT_CAMPAIGN_NEGATIVE_ACK_BODY =
	"Certo, non ti invieremo più promozioni. Grazie!";

const fallbackCampaignRouteActions = (
	buttonId: string,
): CampaignResponseRouteAction[] => {
	if (buttonId === "futura_not_booked") {
		return [
			{ type: "tag_contact", tagLabel: "futura_not_booked" },
			{ type: "open_conversation", queue: "sales" },
		];
	}
	if (buttonId === "futura_already_booked") {
		return [{ type: "tag_contact", tagLabel: "futura_already_booked" }];
	}
	if (buttonId === "marketing_opt_out") {
		return [{ type: "record_opt_out", reason: "marketing_button" }];
	}
	return [];
};

const withDefaultMarketingOptOutAutomationActions = (
	actions: readonly CampaignResponseRouteAction[],
	automationEnabled: boolean,
): CampaignResponseRouteAction[] => {
	const next = [...actions];
	if (!automationEnabled) return next;
	if (next.some((action) => action.type === "start_journey")) return next;
	if (!next.some((action) => action.type === "send_acknowledgement")) {
		next.push({
			type: "send_acknowledgement",
			body: DEFAULT_CAMPAIGN_NEGATIVE_ACK_BODY,
			allowAfterOptOut: true,
		});
	}
	if (!next.some((action) => action.type === "archive_conversation")) {
		next.push({
			type: "archive_conversation",
			reason: "marketing_opt_out_ack_sent",
		});
	}
	return next;
};

const DEFAULT_BUTTON_TITLE_ROUTE_FALLBACKS: Record<string, string> = {
	"Sì, idee": "V10_SEND_IDEAS",
	"Sì, 2 idee": "FUT14_SEND_2_IDEAS",
	"Solo preventivo": "futura_quote_only",
	"Solo preventivi": "futura_quote_only",
	"Vedi proposte": "FUT15_SHOW_OPTIONS",
	"Parla con Elisa": "FUT15_CALL_ELISA",
	"Sì, aggiorna preventivo": "positive_quote_request",
	"Sì, mandami 2-3 opzioni": "positive_quote_request",
	"Invia aggiornamento": "positive_quote_request",
	Chiamami: "positive_call_request",
	"Non quest'anno": "not_this_year",
	"Stop promozioni": "marketing_opt_out",
	"Non contattatemi": "marketing_opt_out",
	"Non contattarmi più": "marketing_opt_out",
	STOP: "marketing_opt_out",
	"Sì, mandami un aggiornamento": "positive_update",
	"Sì, mandatemi proposte": "positive_proposals",
	"Ho già prenotato": "already_booked",
	"Non mi interessa": "marketing_opt_out",
	"Invia offerte aggiornate": "positive_quote_request",
	"Mandami più info": "positive_quote_request",
	"Mandami le opzioni": "positive_quote_request",
	"Sì, mandami le opzioni": "positive_options",
	"Ci penso più avanti": "think_later",
	"Sì, sto cercando": "positive_searching",
	"Solo per curiosità": "just_curious",
	"Ho già risolto": "already_resolved",
	"Magari più avanti": "think_later",
	"Sono a posto, grazie": "already_resolved",
	"Sì, cercami qualcosa": "positive_searching",
};

const resolveDefaultButtonTitleFallback = (
	buttonId: string,
	buttonTitle?: string | null,
): string => {
	if (isFuturaCampaignResponseButtonId(buttonId)) return buttonId;
	for (const candidate of [buttonId, buttonTitle]) {
		const normalizedCandidate = nonEmptyString(candidate);
		if (!normalizedCandidate) continue;
		const mapped = DEFAULT_BUTTON_TITLE_ROUTE_FALLBACKS[normalizedCandidate];
		if (mapped) return mapped;
	}
	return buttonId;
};

const resolveCampaignButtonTitleFallback = (
	campaign: Row<"campaigns">,
	buttonId: string,
	buttonTitle?: string | null,
): string => {
	if (isFuturaCampaignResponseButtonId(buttonId)) return buttonId;
	const metadata = asRecord(campaign.metadata);
	const fallbackMap = asRecord(
		asRecord(metadata?.responseRouteFallbacks)?.buttonTitleToRouteId,
	);
	for (const candidate of [buttonId, buttonTitle]) {
		const normalizedCandidate = nonEmptyString(candidate);
		if (!normalizedCandidate) continue;
		const mapped = nonEmptyString(fallbackMap?.[normalizedCandidate]);
		if (mapped) return mapped;
	}
	return resolveDefaultButtonTitleFallback(buttonId, buttonTitle);
};

const campaignFlowAutomationEnabled = (campaign: Row<"campaigns">): boolean => {
	const metadata = asRecord(campaign.metadata);
	const flowAutomation = asRecord(metadata?.flowAutomation);
	return flowAutomation?.enabled !== false;
};

const campaignButtonReplyAutomationEnabled = (
	campaign: Row<"campaigns">,
): boolean => {
	const metadata = asRecord(campaign.metadata);
	const buttonReplyAutomation = asRecord(metadata?.buttonReplyAutomation);
	return buttonReplyAutomation?.enabled === true;
};

const campaignResponderAutomationConfig = (campaign: Row<"campaigns">) => {
	const metadata = asRecord(campaign.metadata);
	const responderAutomation = asRecord(metadata?.responderAutomation);
	const modelProvider = nonEmptyString(responderAutomation?.modelProvider);
	return {
		enabled: responderAutomation?.enabled === true,
		agentId: nonEmptyString(responderAutomation?.agentId) ?? null,
		agentVersion:
			nonEmptyString(responderAutomation?.agentVersion) ?? "futura-pilot:v1",
		modelProvider:
			modelProvider === "anthropic" ||
			modelProvider === "openai" ||
			modelProvider === "openrouter"
				? modelProvider
				: null,
		modelId: nonEmptyString(responderAutomation?.modelId) ?? null,
	};
};

const CAMPAIGN_RESPONDER_DRAFT_DEDUPE_KEY = (input: {
	readonly campaignId: string;
	readonly campaignRecipientId: string;
	readonly inboundMessageId: string;
	readonly agentVersion: string;
}): string =>
	`campaign.responder.draft:${input.campaignId}:${input.campaignRecipientId}:${input.inboundMessageId}:${input.agentVersion}`;

const queueCampaignResponderDraftBridge = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId?: string | null;
		readonly campaign: Row<"campaigns">;
		readonly campaignRecipientId: string;
		readonly inboundMessageId: string;
	},
): Promise<boolean> => {
	const config = campaignResponderAutomationConfig(input.campaign);
	if (!config.enabled) return false;

	await queueCampaignOutboxJobIdempotentlyInSupabase(
		admin,
		{
			channelId: input.channelId ?? null,
			jobType: "campaign.responder.draft",
			priority: 25,
			maxAttempts: 5,
			dedupeKey: CAMPAIGN_RESPONDER_DRAFT_DEDUPE_KEY({
				campaignId: input.campaign.id,
				campaignRecipientId: input.campaignRecipientId,
				inboundMessageId: input.inboundMessageId,
				agentVersion: config.agentVersion,
			}),
			payload: {
				enabled: true,
				inboundMessageId: input.inboundMessageId,
				campaignId: input.campaign.id,
				campaignRecipientId: input.campaignRecipientId,
				agentId: config.agentId,
				agentVersion: config.agentVersion,
				modelProvider: config.modelProvider,
				modelId: config.modelId,
			} as unknown as Json,
		},
		input.workspaceId,
	);
	return true;
};

const resolveRouteForButton = (
	campaign: Row<"campaigns">,
	buttonId: string,
): CampaignResponseRoute | null => {
	const parsedMetadata = parseCampaignMetadata(campaign.metadata);
	const parsedRoute =
		parsedMetadata?.responseRoutes?.[
			buttonId as keyof NonNullable<CampaignMetadataV1["responseRoutes"]>
		];
	if (parsedRoute) return parsedRoute;

	const rawRoute = asRecord(asRecord(campaign.metadata)?.responseRoutes)?.[
		buttonId
	];
	if (rawRoute) {
		const singleRoute = campaignMetadataV1Schema
			.pick({ responseRoutes: true })
			.safeParse({ responseRoutes: { [buttonId]: rawRoute } });
		if (singleRoute.success) {
			return (
				singleRoute.data.responseRoutes?.[
					buttonId as keyof NonNullable<CampaignMetadataV1["responseRoutes"]>
				] ?? null
			);
		}
	}

	const fallbackActions = fallbackCampaignRouteActions(buttonId);
	return fallbackActions.length > 0
		? { label: buttonId, actions: fallbackActions }
		: null;
};

export const executeCampaignResponseRouteInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: CampaignRouteInput,
): Promise<CampaignResponseRouteResult> => {
	const rawButtonId = nonEmptyString(input.buttonId);
	if (!rawButtonId) return { handled: false, reason: "unknown_button" };

	const source = await resolveCampaignRouteSource(admin, workspaceId, input);
	const buttonId = source
		? resolveCampaignButtonTitleFallback(
				source.campaign,
				rawButtonId,
				input.buttonTitle,
			)
		: resolveDefaultButtonTitleFallback(rawButtonId, input.buttonTitle);

	if (!isFuturaCampaignResponseButtonId(buttonId)) {
		await insertAuditLog(admin, {
			workspaceId,
			actorType: "system",
			action: "campaign.response.unknown_button",
			entityType: "contact",
			entityId: input.contactId,
			summary: `Ignored campaign button response with unknown buttonId ${buttonId}.`,
		});
		return { handled: false, reason: "unknown_button", buttonId };
	}

	if (!source) {
		if (buttonId === "marketing_opt_out") {
			await recordCampaignButtonOptOut(admin, {
				workspaceId,
				contactId: input.contactId,
				channelId: input.channelId,
				buttonId,
				buttonTitle: input.buttonTitle,
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId,
				reason: "marketing_button",
				sourceResolution: "unknown_source",
			});
			await insertAuditLog(admin, {
				workspaceId,
				actorType: "system",
				action: "campaign.response.opt_out_without_source",
				entityType: "contact",
				entityId: input.contactId,
				summary: `Recorded marketing opt-out button ${buttonId} without campaign source context.`,
			});
			return { handled: false, reason: "unknown_source", buttonId };
		}
		await insertAuditLog(admin, {
			workspaceId,
			actorType: "system",
			action: "campaign.response.unknown_source",
			entityType: "contact",
			entityId: input.contactId,
			summary: `Ignored campaign button response ${buttonId}; no exact originating campaign message/recipient was found.`,
		});
		return { handled: false, reason: "unknown_source", buttonId };
	}

	if (source.recipient.contact_id !== input.contactId) {
		return { handled: false, reason: "contact_mismatch", buttonId };
	}

	const route = resolveRouteForButton(source.campaign, buttonId);
	if (!route) {
		await insertAuditLog(admin, {
			workspaceId,
			actorType: "system",
			action: "campaign.response.no_route",
			entityType: "campaign",
			entityId: source.campaign.id,
			summary: `Ignored campaign button response ${buttonId}; campaign has no response route.`,
		});
		return { handled: false, reason: "no_response_route", buttonId };
	}

	const duplicate = isCampaignRecipientResponseDuplicate(
		source.recipient,
		input.inboundMessageId,
	);
	if (duplicate) {
		return {
			handled: true,
			buttonId,
			campaignId: source.campaign.id,
			campaignRecipientId: source.recipient.id,
			duplicate: true,
			actions: [],
		};
	}

	const retryingSameInbound = isRetryableSameInboundCampaignResponse(
		source.recipient,
		input.inboundMessageId,
	);
	if (
		campaignRecipientHasRecordedResponse(source.recipient) &&
		!retryingSameInbound
	) {
		if (buttonId === "marketing_opt_out") {
			await recordCampaignButtonOptOut(admin, {
				workspaceId,
				contactId: input.contactId,
				channelId: input.channelId,
				buttonId,
				buttonTitle: input.buttonTitle ?? route.label,
				campaignId: source.campaign.id,
				campaignRecipientId: source.recipient.id,
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId,
				reason: "marketing_button",
				sourceResolution: "not_first_response",
			});
		}
		await insertAuditLog(admin, {
			workspaceId,
			actorType: "system",
			action: "campaign.response.not_first_response",
			entityType: "campaign_recipient",
			entityId: source.recipient.id,
			summary: `Ignored later campaign response ${buttonId}; recipient already has a first response recorded.`,
		});
		return {
			handled: false,
			reason: "not_first_response",
			buttonId,
		};
	}

	const currentMetadata = readCampaignRecipientMetadata(source.recipient);
	const claim = retryingSameInbound
		? null
		: await claimCampaignRecipientFirstResponse(admin, {
				workspaceId,
				campaignId: source.campaign.id,
				campaignRecipientId: source.recipient.id,
				currentMetadata,
				buttonId,
				buttonTitle: input.buttonTitle,
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId,
				routeLabel: route.label,
			});
	if (!retryingSameInbound && !claim) {
		if (buttonId === "marketing_opt_out") {
			await recordCampaignButtonOptOut(admin, {
				workspaceId,
				contactId: input.contactId,
				channelId: input.channelId,
				buttonId,
				buttonTitle: input.buttonTitle ?? route.label,
				campaignId: source.campaign.id,
				campaignRecipientId: source.recipient.id,
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId,
				reason: "marketing_button",
				sourceResolution: "not_first_response",
			});
		}
		await insertAuditLog(admin, {
			workspaceId,
			actorType: "system",
			action: "campaign.response.not_first_response",
			entityType: "campaign_recipient",
			entityId: source.recipient.id,
			summary: `Ignored later campaign response ${buttonId}; recipient already has a first response recorded.`,
		});
		return {
			handled: false,
			reason: "not_first_response",
			buttonId,
		};
	}
	const routeState = claim ?? {
		respondedAt:
			nonEmptyString(asRecord(currentMetadata.response)?.respondedAt) ??
			nowIso(),
		metadata: currentMetadata,
		responseMetadata: {
			...(asRecord(currentMetadata.response) ?? {}),
			buttonId,
			buttonTitle: input.buttonTitle ?? route.label,
			inboundMessageId: input.inboundMessageId,
			providerMessageId: input.providerMessageId ?? null,
			routeLabel: route.label,
			routeActionStatus: "pending",
		},
	};

	const automationEnabled = campaignButtonReplyAutomationEnabled(
		source.campaign,
	);
	const automatedActionTypes = new Set<CampaignResponseRouteAction["type"]>([
		"send_acknowledgement",
		"archive_conversation",
	]);
	const configuredActions =
		buttonId === "marketing_opt_out"
			? [
					route.actions.find((action) => action.type === "record_opt_out") ?? {
						type: "record_opt_out",
						reason: "marketing_button",
					},
					...withDefaultMarketingOptOutAutomationActions(
						route.actions.filter((action) => {
							if (action.type === "record_opt_out") return false;
							if (action.type === "start_journey") return true;
							return automationEnabled && automatedActionTypes.has(action.type);
						}),
						automationEnabled,
					),
				]
			: campaignFlowAutomationEnabled(source.campaign)
				? route.actions.filter(
						(action) =>
							automationEnabled || !automatedActionTypes.has(action.type),
					)
				: route.actions.filter(
						(action) =>
							action.type !== "start_journey" &&
							(automationEnabled || !automatedActionTypes.has(action.type)),
					);
	const hasConfiguredTagAction = configuredActions.some(
		(action) => action.type === "tag_contact",
	);
	const defaultTagLabel = defaultCampaignResponseTagLabel(buttonId);
	if (defaultTagLabel && !hasConfiguredTagAction) {
		configuredActions.unshift({
			type: "tag_contact",
			tagLabel: defaultTagLabel,
		});
	}

	const actionOutcomes: CampaignRouteActionOutcome[] = [];
	try {
		for (const action of configuredActions) {
			if (
				buttonId === "futura_already_booked" &&
				action.type === "record_opt_out"
			) {
				await insertAuditLog(admin, {
					workspaceId,
					actorType: "system",
					action: "campaign.response.opt_out_skipped",
					entityType: "campaign_recipient",
					entityId: source.recipient.id,
					summary:
						"Skipped opt-out action for futura_already_booked response route by safety policy.",
				});
				continue;
			}
			const outcome = await applyCampaignResponseRouteAction(admin, {
				workspaceId,
				contactId: input.contactId,
				channelId: input.channelId,
				conversationId: input.conversationId,
				campaignId: source.campaign.id,
				campaignRecipientId: source.recipient.id,
				buttonId,
				buttonTitle: input.buttonTitle ?? route.label,
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId,
				action,
			});
			if (outcome) actionOutcomes.push(outcome);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await markCampaignRecipientRouteActionStatus(admin, {
			workspaceId,
			campaignId: source.campaign.id,
			campaignRecipientId: source.recipient.id,
			metadata: routeState.metadata,
			responseMetadata: routeState.responseMetadata,
			status: "failed",
			error: message,
		});
		throw error;
	}

	const campaignResponderDraftQueued =
		buttonId !== "marketing_opt_out" &&
		(await queueCampaignResponderDraftBridge(admin, {
			workspaceId,
			channelId: input.channelId,
			campaign: source.campaign,
			campaignRecipientId: source.recipient.id,
			inboundMessageId: input.inboundMessageId,
		}));
	if (campaignResponderDraftQueued)
		actionOutcomes.push("responder_draft_queued");

	await markCampaignRecipientRouteActionStatus(admin, {
		workspaceId,
		campaignId: source.campaign.id,
		campaignRecipientId: source.recipient.id,
		metadata: routeState.metadata,
		responseMetadata: routeState.responseMetadata,
		status: "succeeded",
		actions: actionOutcomes,
	});

	await insertAuditLog(admin, {
		workspaceId,
		actorType: "system",
		action: "campaign.response.routed",
		entityType: "campaign_recipient",
		entityId: source.recipient.id,
		summary: `Routed campaign response ${buttonId} for campaign ${source.campaign.id}; actions=${actionOutcomes.join(",") || "none"}.`,
	});

	return {
		handled: true,
		buttonId,
		campaignId: source.campaign.id,
		campaignRecipientId: source.recipient.id,
		duplicate: false,
		actions: actionOutcomes,
	};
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
	const stats = await fetchCampaignRecipientStats(
		admin,
		resolvedWorkspaceId,
		campaignIds,
	);

	return campaignRows.map((campaign) => {
		const counts = stats.get(campaign.id) ?? emptyCampaignDeliveryCounts();

		return mapCampaignRowToDomain(campaign, {
			messageTemplate:
				(campaign.template_id
					? templateMap.get(campaign.template_id)
					: undefined) ?? "Unmapped template",
			queuedCount: counts.queued,
			sentCount: counts.sent,
			deliveredCount: counts.delivered,
			readCount: counts.read,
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

	const counts = await fetchSingleCampaignRecipientStats(
		admin,
		workspaceId,
		campaignId,
	);

	return mapCampaignRowToDomain(data, {
		messageTemplate: templateName,
		queuedCount: counts.queued,
		sentCount: counts.sent,
		deliveredCount: counts.delivered,
		readCount: counts.read,
		failedCount: counts.failed,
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

export const updateCampaignSettingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly campaignId: string;
		readonly autoArchiveAfterHours?: number | null;
		readonly responderAutomation?:
			| CampaignMetadataV1["responderAutomation"]
			| null;
		readonly buttonReplyAutomation?:
			| CampaignMetadataV1["buttonReplyAutomation"]
			| null;
	},
): Promise<Campaign> => {
	const existing = await admin
		.from("campaigns")
		.select("metadata")
		.eq("id", input.campaignId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (existing.error) {
		throw new Error(
			`updateCampaignSettings: load metadata: ${existing.error.message}`,
		);
	}
	if (!existing.data)
		throw new Error("updateCampaignSettings: campaign not found");

	const updatePayload: Record<string, unknown> = {};
	if (input.autoArchiveAfterHours !== undefined) {
		updatePayload.auto_archive_after_hours = input.autoArchiveAfterHours;
	}
	if (
		input.responderAutomation !== undefined ||
		input.buttonReplyAutomation !== undefined
	) {
		const metadata = {
			...asJsonRecord(existing.data.metadata),
			...(input.responderAutomation === undefined ||
			input.responderAutomation === null
				? {}
				: {
						responderAutomation: input.responderAutomation as unknown as Json,
					}),
			...(input.buttonReplyAutomation === undefined ||
			input.buttonReplyAutomation === null
				? {}
				: {
						buttonReplyAutomation:
							input.buttonReplyAutomation as unknown as Json,
					}),
		};
		if (input.responderAutomation === null) {
			delete metadata.responderAutomation;
		}
		if (input.buttonReplyAutomation === null) {
			delete metadata.buttonReplyAutomation;
		}
		updatePayload.metadata = metadata;
	}

	// biome-ignore lint/suspicious/noExplicitAny: auto_archive_after_hours not yet in generated types
	const { data, error } = await (admin as any)
		.from("campaigns")
		.update(updatePayload)
		.eq("id", input.campaignId)
		.eq("workspace_id", input.workspaceId)
		.select("*")
		.single();
	if (error) throw new Error(`updateCampaignSettings: ${error.message}`);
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
	options: CampaignLaunchOptions = {},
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
	const launchableStatuses: readonly Row<"campaigns">["status"][] =
		options.source === "system" ? ["draft", "scheduled", "running"] : ["draft"];
	if (!launchableStatuses.some((status) => status === campaign.status)) {
		throw new Error(
			`launchCampaign: campaign ${campaignId} has status '${campaign.status}', expected ${launchableStatuses.map((status) => `'${status}'`).join(", ")}`,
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

		const invalidCount = isFuturaCampaign
			? ((isJsonRecord(campaign.metadata) &&
				isJsonRecord(campaign.metadata.materialization) &&
				typeof campaign.metadata.materialization.invalidCount === "number"
					? campaign.metadata.materialization.invalidCount
					: 0) as number)
			: 0;
		if (invalidCount > 0) {
			throw new Error(
				`launchCampaign: ${invalidCount} invalid recipient(s) missing valid phone numbers`,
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
		if (
			options.expectedQueuedRecipientCount !== undefined &&
			queuedCount !== options.expectedQueuedRecipientCount
		) {
			throw new Error(
				`launchCampaign: queued recipient count ${queuedCount} does not match acknowledgedRecipientCount ${options.expectedQueuedRecipientCount}`,
			);
		}

		// BORD-700: campaign safety launch guard. Enabled per-call
		// (options.requireSafetyPreflight) or per-campaign via metadata
		// launchSafety.requireSafetyPreflight. When on, refuse launch unless the
		// latest completed safety preflight audit (BORD-701) has zero hard blocks
		// AND its recipient_set_hash matches the live queued recipient set (i.e.
		// recipients have not changed since the audit ran). Resolves the audit by
		// batchKey when present, else by campaign id.
		//
		// FAIL-CLOSED: the enable flag is read from RAW metadata JSON, NOT from
		// the parsed-schema result. If we keyed off parsedMetadata.success a
		// campaign that requests the guard but also has any unrelated malformed
		// metadata field would silently launch UNGUARDED — the exact failure the
		// gate exists to prevent (adversarial review blocker #1).
		const rawLaunchSafety =
			isJsonRecord(campaign.metadata) &&
			isJsonRecord(campaign.metadata.launchSafety)
				? campaign.metadata.launchSafety
				: null;
		const requireSafetyPreflight =
			options.requireSafetyPreflight === true ||
			rawLaunchSafety?.requireSafetyPreflight === true;
		if (requireSafetyPreflight) {
			const batchKey =
				isJsonRecord(campaign.metadata) &&
				typeof campaign.metadata.batchKey === "string" &&
				campaign.metadata.batchKey.trim().length > 0
					? campaign.metadata.batchKey
					: null;

			// The audit's recipient_set_hash covers the SAME population the audit
			// ran over. A batchKey audit hashes the union of all queued recipients
			// across the batch family; a campaign-id audit hashes a single
			// campaign. The live hash MUST be computed over the matching population
			// or it can never match (adversarial review blocker #2).
			let liveRecipientQuery = admin
				.from("campaign_recipients")
				.select("id")
				.eq("workspace_id", workspaceId)
				.eq("status", "queued");
			if (batchKey) {
				const { data: batchCampaigns, error: batchError } = await admin
					.from("campaigns")
					.select("id")
					.eq("workspace_id", workspaceId)
					.eq("metadata->>batchKey", batchKey);
				if (batchError) {
					throw new Error(
						`launchCampaign: load batch campaigns for safety guard: ${batchError.message}`,
					);
				}
				const batchCampaignIds = (batchCampaigns ?? []).map((row) =>
					String(row.id),
				);
				// Guard against an empty resolve (batchKey typo / metadata drift)
				// leaving an unbounded query — fail closed.
				if (batchCampaignIds.length === 0) {
					throw new Error(
						`launchCampaign: safety guard found no campaigns for batchKey '${batchKey}'`,
					);
				}
				liveRecipientQuery = admin
					.from("campaign_recipients")
					.select("id")
					.eq("workspace_id", workspaceId)
					.eq("status", "queued")
					.in("campaign_id", batchCampaignIds);
			} else {
				liveRecipientQuery = liveRecipientQuery.eq("campaign_id", campaignId);
			}
			const { data: queuedRows, error: queuedRowsError } =
				await liveRecipientQuery;
			if (queuedRowsError) {
				throw new Error(
					`launchCampaign: load queued recipient ids for safety guard: ${queuedRowsError.message}`,
				);
			}
			const liveQueuedIds = (queuedRows ?? []).map((row) => String(row.id));
			const audit = await getLatestCampaignSafetyAuditFromSupabase(admin, {
				workspaceId,
				batchKey,
				campaignId,
			});
			const verdict = evaluateCampaignLaunchGuard(audit, liveQueuedIds);
			if (!verdict.ok) {
				throw new Error(
					`launchCampaign: blocked by safety preflight guard: ${verdict.reason}`,
				);
			}
		}

		return {
			queuedRecipientCount: queuedCount,
			dispatchScheduledAt: campaign.send_start_at ?? undefined,
		};
	} catch (error) {
		const reason =
			error instanceof Error ? error.message : "unknown preflight error";
		const isCountAcknowledgementMismatch =
			options.expectedQueuedRecipientCount !== undefined &&
			reason.includes("does not match acknowledgedRecipientCount");
		if (!isCountAcknowledgementMismatch) {
			await markCampaignLaunchFailed(admin, campaign, reason);
		}
		throw error;
	}
};

export const launchCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
	options: CampaignLaunchOptions = {},
): Promise<Campaign> => {
	const preflight = await preflightCampaignLaunch(
		admin,
		campaignId,
		workspaceId,
		options,
	);
	const launchableStatuses: readonly Row<"campaigns">["status"][] =
		options.source === "system" ? ["draft", "scheduled", "running"] : ["draft"];
	const { data, error } = await admin
		.from("campaigns")
		.update({ status: "running" })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.in("status", launchableStatuses)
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

	return (
		(await getCampaignByIdFromSupabase(admin, campaignId, workspaceId)) ??
		mapCampaignRowToDomain(data)
	);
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
	readonly invalidCount: number;
	readonly duplicateCount: number;
	readonly materializedAt: string;
};

type MaterializationContact = Pick<
	Row<"contacts">,
	| "consent_state"
	| "id"
	| "locale"
	| "metadata"
	| "name"
	| "phone_e164"
	| "subscriber_status"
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

async function queueCampaignOutboxJobIdempotentlyInSupabase(
	admin: SupabaseClient<Database>,
	input: CampaignOutboxJobInput,
	workspaceId: string,
): Promise<void> {
	if (!input.dedupeKey) {
		await queueOutboxJobInSupabase(admin, input, workspaceId);
		return;
	}

	const existing = await admin
		.from("outbox_jobs")
		.select("id")
		.eq("workspace_id", workspaceId)
		.eq("dedupe_key", input.dedupeKey)
		.maybeSingle();
	if (existing.error) {
		throw new Error(
			`queueOutboxJobIdempotently: load existing job: ${existing.error.message}`,
		);
	}
	if (existing.data) {
		return;
	}

	await resolveWorkspaceContext(admin, { workspaceId });
	// Use an insert-ignore upsert for deduped jobs so webhook redelivery and
	// concurrent workers do not surface unique dedupe-key conflicts in production.
	const doorbell = isOutboxDoorbellEnabled();
	const upsert = admin.from("outbox_jobs").upsert(
		{
			workspace_id: workspaceId,
			channel_id: input.channelId ?? null,
			job_type: input.jobType,
			status: "pending",
			priority: input.priority ?? 100,
			scheduled_at: input.scheduledAt ?? nowIso(),
			attempt_count: 0,
			max_attempts: input.maxAttempts ?? 10,
			dedupe_key: input.dedupeKey,
			payload: input.payload ?? {},
			trace_id: input.traceId ?? null,
		} as unknown as TablesInsert<"outbox_jobs">,
		{ onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true },
	);
	// BORD-1091: return the row only while the doorbell is on (flag-off request unchanged).
	const result = doorbell
		? await upsert.select(OUTBOX_DOORBELL_JOB_COLUMNS)
		: await upsert;
	if (result.error) {
		throw new Error(
			`queue ${input.jobType} job idempotently: ${result.error.message}`,
		);
	}
	if (doorbell) await ringOutboxDoorbellsForRows(result.data);
}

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

const TEMPLATE_WABA_MISMATCH_ERROR_CODE = "template_waba_mismatch";

type CampaignDispatchTemplateRow = Pick<
	Row<"templates">,
	| "channel_id"
	| "components"
	| "id"
	| "locale"
	| "name"
	| "preview"
	| "status"
	| "workspace_id"
> & { readonly current_version_id?: string | null };

class CampaignDispatchRecipientError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "CampaignDispatchRecipientError";
	}
}

const resolveCampaignTemplateChannelOwnershipError = async (
	admin: SupabaseClient<Database>,
	campaign: Pick<Row<"campaigns">, "channel_id" | "id" | "workspace_id">,
	template: Pick<Row<"templates">, "channel_id" | "id"> | null | undefined,
): Promise<string | undefined> => {
	if (!template?.channel_id) {
		return undefined;
	}

	const channelIds = Array.from(
		new Set([campaign.channel_id, template.channel_id]),
	);
	const { data: channels, error: channelsError } = await admin
		.from("channels")
		.select("id, waba_id")
		.eq("workspace_id", campaign.workspace_id)
		.in("id", channelIds);
	if (channelsError) {
		throw new Error(
			`dispatchCampaign: validate template WABA ownership: ${channelsError.message}`,
		);
	}

	const channelById = new Map(
		(channels ?? []).map((channel) => [channel.id, channel]),
	);
	const campaignChannel = channelById.get(campaign.channel_id);
	if (!campaignChannel) {
		return `template WABA ownership could not be validated: campaign channel ${campaign.channel_id} was not found in workspace ${campaign.workspace_id}`;
	}

	const templateChannel = channelById.get(template.channel_id);
	if (!templateChannel) {
		return `template WABA ownership could not be validated: template ${template.id} is bound to channel ${template.channel_id}, which was not found in workspace ${campaign.workspace_id}`;
	}

	if (templateChannel.waba_id !== campaignChannel.waba_id) {
		return `template ${template.id} belongs to WABA ${templateChannel.waba_id} via channel ${template.channel_id}, but campaign ${campaign.id} uses channel ${campaign.channel_id} on WABA ${campaignChannel.waba_id}`;
	}

	return undefined;
};

const resolveCampaignDispatchTemplate = async (
	admin: SupabaseClient<Database>,
	campaign: Pick<Row<"campaigns">, "template_id" | "workspace_id">,
	templateBinding: CampaignTemplateBindingForDispatch | undefined,
): Promise<CampaignDispatchTemplateRow | null> => {
	const boundTemplateId = templateBinding?.templateId ?? campaign.template_id;
	if (boundTemplateId) {
		// BORD-760: current_version_id awaits generated Supabase types.
		// biome-ignore lint/suspicious/noExplicitAny: current_version_id awaits generated Supabase types
		const { data: template, error: templateError } = await (admin as any)
			.from("templates")
			.select(
				"id, workspace_id, name, locale, status, preview, components, channel_id, current_version_id",
			)
			.eq("id", boundTemplateId)
			.eq("workspace_id", campaign.workspace_id)
			.maybeSingle();
		if (templateError) {
			throw new Error(
				`dispatchCampaign: load template ${boundTemplateId}: ${templateError.message}`,
			);
		}
		return (template as CampaignDispatchTemplateRow | null) ?? null;
	}

	if (!templateBinding?.templateName) {
		return null;
	}

	// BORD-760: current_version_id awaits generated Supabase types.
	// biome-ignore lint/suspicious/noExplicitAny: current_version_id awaits generated Supabase types
	let query = (admin as any)
		.from("templates")
		.select(
			"id, workspace_id, name, locale, status, preview, components, channel_id, current_version_id",
		)
		.eq("workspace_id", campaign.workspace_id)
		.eq("name", templateBinding.templateName);
	if (templateBinding.locale) {
		query = query.eq("locale", templateBinding.locale);
	}
	const { data: templates, error: templateError } = await query;
	if (templateError) {
		throw new Error(
			`dispatchCampaign: load template binding ${templateBinding.templateName}: ${templateError.message}`,
		);
	}

	return (templates?.[0] as CampaignDispatchTemplateRow | undefined) ?? null;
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
		.select(
			"id, consent_state, locale, metadata, name, phone_e164, subscriber_status",
		)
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

const loadCampaignMaterializationContacts = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<{
	readonly campaign: Pick<
		Row<"campaigns">,
		"id" | "metadata" | "template_id" | "workspace_id"
	>;
	readonly contacts: MaterializationContact[];
}> => {
	const { data: campaign, error: campaignError } = await admin
		.from("campaigns")
		.select("id, workspace_id, metadata, template_id")
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (campaignError) {
		throw new Error(
			`materializeCampaignRecipients: load campaign: ${campaignError.message}`,
		);
	}
	if (!campaign) {
		throw new Error(
			`materializeCampaignRecipients: campaign ${campaignId} not found in workspace ${workspaceId}`,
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

	const contacts = await resolveAudienceContacts(admin, workspaceId, audience);
	return { campaign, contacts };
};

const hasSendablePhone = (contact: MaterializationContact): boolean =>
	typeof contact.phone_e164 === "string" &&
	/^\+[1-9]\d{6,14}$/.test(contact.phone_e164);

type CampaignStagedRecipient = Pick<
	Row<"campaign_recipients">,
	"contact_id" | "status"
> &
	CampaignRecipientPersonalization;

// One row per (campaign, contact). Bound UUID lists independently of the
// dispatch batch size, below both URL and PostgREST response limits.
const STAGED_CONTACT_LOOKUP_SIZE = 100;
const readExistingCampaignRecipientSummaries = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly campaignId: string;
		readonly workspaceId: string;
		readonly contactIds: readonly string[];
	},
): Promise<CampaignStagedRecipient[]> => {
	const rows: CampaignStagedRecipient[] = [];
	for (
		let offset = 0;
		offset < input.contactIds.length;
		offset += STAGED_CONTACT_LOOKUP_SIZE
	) {
		const { data, error } = await admin
			.from("campaign_recipients")
			// As at dispatch, use * for portability: the optional staged first name
			// is in metadata, a column absent on older installations and generated types.
			.select("*")
			.eq("campaign_id", input.campaignId)
			.eq("workspace_id", input.workspaceId)
			.in(
				"contact_id",
				input.contactIds.slice(offset, offset + STAGED_CONTACT_LOOKUP_SIZE),
			);
		if (error || !data) throw new Error("campaign_recipient_lookup_failed");
		for (const recipient of data) {
			const { contact_id, status, metadata }: CampaignStagedRecipient =
				recipient;
			rows.push({ contact_id, status, metadata });
		}
	}
	return rows;
};

export const previewCampaignMaterializationInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
	options: { readonly sampleLimit?: number } = {},
): Promise<CampaignMaterializationPreviewResult> => {
	const { campaign, contacts: audienceContacts } =
		await loadCampaignMaterializationContacts(admin, campaignId, workspaceId);
	await resolveLaunchTemplate(admin, campaign);

	const contactsById = new Map<string, MaterializationContact>();
	for (const contact of audienceContacts) {
		contactsById.set(contact.id, contact);
	}

	let suppressedCount = 0;
	let invalidCount = 0;
	const eligibleContacts: MaterializationContact[] = [];
	for (const contact of contactsById.values()) {
		if (
			contact.consent_state === "opted_out" ||
			contact.subscriber_status === "unsubscribed"
		) {
			suppressedCount++;
			continue;
		}
		if (!hasSendablePhone(contact)) {
			invalidCount++;
			continue;
		}
		eligibleContacts.push(contact);
	}

	const existingRecipients = await readExistingCampaignRecipientSummaries(
		admin,
		{
			campaignId,
			workspaceId,
			contactIds: eligibleContacts.map((contact) => contact.id),
		},
	);
	const existingContactIds = new Set(
		existingRecipients.map((recipient) => recipient.contact_id),
	);
	const existingQueuedRecipientCount = existingRecipients.filter(
		(recipient) => recipient.status === "queued",
	).length;

	const templateBinding = extractTemplateBindingForDispatch(campaign.metadata);
	let templateName: string | null = templateBinding?.templateName ?? null;
	let templateLocale: string | null = templateBinding?.locale ?? null;
	const previewTemplate = await resolveCampaignDispatchTemplate(
		admin,
		campaign,
		templateBinding,
	);
	templateName = templateName ?? previewTemplate?.name ?? null;
	templateLocale = templateLocale ?? previewTemplate?.locale ?? null;
	const strict = requiresCheckedRender(campaign.metadata);
	const render = createCampaignRenderer(
		previewTemplate,
		templateBinding,
		strict,
	);
	const sampleLimit = Math.max(0, options.sampleLimit ?? 5);
	const sampleRecipients: CampaignMaterializationPreviewSample[] = [];
	const staged = new Map(
		existingRecipients.map((row) => [row.contact_id, row]),
	);
	for (const contact of eligibleContacts) {
		// Only return a bounded sample, even though a guarded review checks every row.
		if (!strict && sampleRecipients.length >= sampleLimit) break;
		const rendered = render(contact, staged.get(contact.id));
		if (sampleRecipients.length < sampleLimit)
			sampleRecipients.push({
				contactId: contact.id,
				name: contact.name ?? null,
				phoneE164: contact.phone_e164 ?? null,
				locale: contact.locale ?? null,
				consentState: contact.consent_state ?? null,
				subscriberStatus: contact.subscriber_status ?? null,
				templateName,
				templateLocale,
				...rendered,
			});
	}

	return {
		eligibleCount: eligibleContacts.length,
		suppressedCount,
		invalidCount,
		duplicateCount: existingContactIds.size,
		queuedRecipientCount:
			existingQueuedRecipientCount +
			Math.max(0, eligibleContacts.length - existingContactIds.size),
		sampleRecipients,
	};
};

export const materializeCampaignRecipientsInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<CampaignRecipientMaterializationResult> => {
	const resolvedWorkspaceId = workspaceId;

	const { campaign, contacts: audienceContacts } =
		await loadCampaignMaterializationContacts(
			admin,
			campaignId,
			resolvedWorkspaceId,
		);
	const contactsById = new Map<string, MaterializationContact>();
	for (const contact of audienceContacts) {
		contactsById.set(contact.id, contact);
	}

	let skippedOptOutCount = 0;
	let invalidCount = 0;
	const eligibleContactIds: string[] = [];
	for (const contact of contactsById.values()) {
		if (
			contact.consent_state === "opted_out" ||
			contact.subscriber_status === "unsubscribed"
		) {
			skippedOptOutCount++;
			continue;
		}
		if (!hasSendablePhone(contact)) {
			invalidCount++;
			continue;
		}
		eligibleContactIds.push(contact.id);
	}

	const existingRecipients = await readExistingCampaignRecipientSummaries(
		admin,
		{
			campaignId,
			workspaceId: resolvedWorkspaceId,
			contactIds: eligibleContactIds,
		},
	);
	const staged = new Map(
		existingRecipients.map((row) => [row.contact_id, row]),
	);
	// Fail before the first insert, including unresolved values beyond the sample.
	if (requiresCheckedRender(campaign.metadata)) {
		const binding = extractTemplateBindingForDispatch(campaign.metadata);
		const template = await resolveCampaignDispatchTemplate(
			admin,
			campaign,
			binding,
		);
		const render = createCampaignRenderer(template, binding, true);
		for (const id of eligibleContactIds)
			render(contactsById.get(id), staged.get(id));
	}

	let duplicateCount = staged.size;

	const rowsToInsert: TablesInsert<"campaign_recipients">[] = eligibleContactIds
		.filter((contactId) => !staged.has(contactId))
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
		invalidCount,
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

// BORD-856: read launchConversationLabels from campaign metadata and resolve
// them to conversation_labels ids (creating workspace-scoped rows on demand).
// Returns [] when the metadata carries no labels; failures here must not
// break dispatch (caller treats labels as best-effort, errors logged).
const resolveLaunchConversationLabelIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	metadata: unknown,
): Promise<readonly string[]> => {
	const names = (() => {
		if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
			return [];
		}
		const raw = (metadata as Record<string, unknown>).launchConversationLabels;
		if (!Array.isArray(raw)) return [];
		return raw
			.filter((value): value is string => typeof value === "string")
			.map((value) => value.trim())
			.filter((value) => value.length > 0)
			.slice(0, 10);
	})();
	if (names.length === 0) return [];

	const ids: string[] = [];
	for (const name of names) {
		try {
			// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
			const upsertResult = await (admin as any)
				.from("conversation_labels")
				.upsert(
					[
						{
							workspace_id: workspaceId,
							name,
							color: "#6366f1",
							// Campaign launch labels are machine-generated; keep them out
							// of the /inbox filter pane (still rendered as badges).
							source: "system",
						},
					],
					{
						onConflict: "workspace_id,name",
						ignoreDuplicates: true,
					},
				);
			if (upsertResult.error) {
				console.warn(
					`[dispatchCampaign] launch label ensure failed for "${name}": ${upsertResult.error.message}`,
				);
				continue;
			}
			// biome-ignore lint/suspicious/noExplicitAny: conversation_labels generated types may lag in deployments.
			const labelResult = await (admin as any)
				.from("conversation_labels")
				.select("id")
				.eq("workspace_id", workspaceId)
				.eq("name", name)
				.maybeSingle();
			const labelId =
				typeof labelResult.data?.id === "string" ? labelResult.data.id : null;
			if (labelId) ids.push(labelId);
		} catch (labelError) {
			console.warn(
				`[dispatchCampaign] launch label resolve failed for "${name}": ${
					labelError instanceof Error ? labelError.message : String(labelError)
				}`,
			);
		}
	}
	return ids;
};

// BORD-856: link resolved launch labels to a conversation (idempotent;
// best-effort — label failures never break dispatch).
const linkLaunchLabelsToConversation = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	labelIds: readonly string[],
): Promise<void> => {
	if (labelIds.length === 0) return;
	try {
		// biome-ignore lint/suspicious/noExplicitAny: conversation_label_links generated types may lag in deployments.
		const linkResult = await (admin as any)
			.from("conversation_label_links")
			.upsert(
				labelIds.map((labelId) => ({
					conversation_id: conversationId,
					label_id: labelId,
				})),
				{ onConflict: "conversation_id,label_id", ignoreDuplicates: true },
			);
		if (linkResult.error) {
			console.warn(
				`[dispatchCampaign] launch label link failed for conversation ${conversationId}: ${linkResult.error.message}`,
			);
		}
	} catch (linkError) {
		console.warn(
			`[dispatchCampaign] launch label link failed for conversation ${conversationId}: ${
				linkError instanceof Error ? linkError.message : String(linkError)
			}`,
		);
	}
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
	const dispatchTemplate = await resolveCampaignDispatchTemplate(
		admin,
		campaign,
		templateBinding,
	);
	const templateOwnershipError =
		await resolveCampaignTemplateChannelOwnershipError(
			admin,
			campaign,
			dispatchTemplate,
		);
	const templateName =
		templateBinding?.templateName ?? dispatchTemplate?.name ?? null;
	const templateLocale =
		templateBinding?.locale ?? dispatchTemplate?.locale ?? undefined;
	const render = createCampaignRenderer(
		dispatchTemplate,
		templateBinding,
		requiresCheckedRender(campaign.metadata),
	);
	const templateVersion = dispatchTemplate
		? await resolveTemplateVersionForTemplate(admin, {
				workspaceId: campaign.workspace_id,
				template: dispatchTemplate,
			})
		: null;
	const templateVersionId = templateVersion?.id ?? null;

	// BORD-856: resolve launch conversation labels once per dispatch batch.
	// Label names come from campaign metadata; rows are created on demand and
	// linked idempotently to every conversation the dispatch touches below.
	const launchLabelIds = await resolveLaunchConversationLabelIds(
		admin,
		campaign.workspace_id,
		campaign.metadata,
	);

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
			if (templateOwnershipError) {
				throw new CampaignDispatchRecipientError(
					TEMPLATE_WABA_MISMATCH_ERROR_CODE,
					templateOwnershipError,
				);
			}

			const { templateComponents, renderedBody: messageBody } = render(
				contact,
				recipient,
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

			// BORD-856: apply launch conversation labels to every conversation the
			// dispatch touches (existing or just created). Idempotent, best-effort.
			await linkLaunchLabelsToConversation(
				admin,
				conversationId,
				launchLabelIds,
			);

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
					// BORD-760: template_version_id awaits generated Supabase types.
					...(templateVersionId
						? ({ template_version_id: templateVersionId } as Record<
								string,
								unknown
							>)
						: {}),
					payload: {
						body: messageBody,
						sendMode: "template",
						templateName,
						...(templateLocale ? { templateLocale } : {}),
						...(templateVersionId ? { templateVersionId } : {}),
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
					channelId: campaign.channel_id,
					jobType: "message.dispatch",
					priority: OUTBOX_PRIORITY.TEMPLATE_DISPATCH,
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
						...(templateVersionId ? { templateVersionId } : {}),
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
					// BORD-760: template_version_id awaits generated Supabase types.
					...(templateVersionId
						? ({ template_version_id: templateVersionId } as Record<
								string,
								unknown
							>)
						: {}),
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
			const errorCode =
				err instanceof CampaignDispatchRecipientError ? err.code : undefined;
			console.error(
				`[dispatchCampaign] failed for recipient ${recipient.id}: ${errorMessage}`,
			);

			// Mark recipient as failed
			const failedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "failed",
					...(errorCode ? { error_code: errorCode } : {}),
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
