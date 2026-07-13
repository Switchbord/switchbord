import { z } from "zod";

export const CONNECTOR_MANIFEST_V1_VERSION = "connector_manifest_v1" as const;
export const CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION =
	"connector_draft_run_request_v1" as const;
export const CONNECTOR_DRAFT_RUN_RESPONSE_V1_VERSION =
	"connector_draft_run_response_v1" as const;

const stableIdMessage =
	"id must be a stable lowercase identifier, not free-form instructions";

export const connectorIdSchema = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.regex(/^[a-z][a-z0-9_.:-]*$/, { message: stableIdMessage });

export const connectorActionIdSchema = z
	.string()
	.trim()
	.min(1)
	.max(120)
	.regex(/^[a-z][a-z0-9_.:-]*$/, { message: stableIdMessage });

export const connectorEventIdSchema = connectorActionIdSchema;
export const connectorCapabilityIdSchema = connectorActionIdSchema;

const jsonSchemaLikeSchema: z.ZodType<Record<string, unknown>> = z
	.record(z.string(), z.unknown())
	.refine((value) => value.type !== undefined, {
		message: "schema must include a type field",
	});

export const connectorKindSchema = z.enum([
	"external_agent",
	"crm",
	"service_desk",
	"esp",
	"webhook",
	"custom",
]);

export const connectorCapabilityTypeSchema = z.enum([
	"draft_run",
	"knowledge_lookup",
	"tool_call",
	"customer_message_send",
	"contact_sync",
	"ticket_create",
	"audience_sync",
	"webhook_trigger",
]);

const connectorCapabilitySchema = z
	.object({
		id: connectorCapabilityIdSchema,
		label: z.string().trim().min(1).max(120),
		type: connectorCapabilityTypeSchema,
		description: z.string().trim().min(1).max(1000).optional(),
		draftOnly: z.boolean(),
		requiresHumanApproval: z.boolean(),
	})
	.strict();

const connectorActionSchema = z
	.object({
		id: connectorActionIdSchema,
		label: z.string().trim().min(1).max(120),
		capabilityId: connectorCapabilityIdSchema,
		description: z.string().trim().min(1).max(1000).optional(),
		draftOnly: z.boolean(),
		requiresHumanApproval: z.boolean(),
		inputSchema: jsonSchemaLikeSchema,
		outputSchema: jsonSchemaLikeSchema.optional(),
	})
	.strict();

const connectorEventSchema = z
	.object({
		id: connectorEventIdSchema,
		label: z.string().trim().min(1).max(120),
		direction: z.enum(["inbound", "outbound"]),
		description: z.string().trim().min(1).max(1000).optional(),
		payloadSchema: jsonSchemaLikeSchema.optional(),
	})
	.strict();

const connectorAuthSchema = z.discriminatedUnion("type", [
	z
		.object({
			type: z.literal("none"),
		})
		.strict(),
	z
		.object({
			type: z.literal("bearer_token"),
			secretKind: z.string().trim().min(1).max(120),
		})
		.strict(),
	z
		.object({
			type: z.literal("api_key"),
			secretKind: z.string().trim().min(1).max(120),
			headerName: z.string().trim().min(1).max(120),
		})
		.strict(),
	z
		.object({
			type: z.literal("hmac"),
			secretKind: z.string().trim().min(1).max(120),
			signatureHeader: z.string().trim().min(1).max(120),
		})
		.strict(),
]);

const connectorEndpointsSchema = z
	.object({
		draftRunUrl: z.string().url().optional(),
		manifestUrl: z.string().url().optional(),
		testConnectionUrl: z.string().url().optional(),
		webhookUrl: z.string().url().optional(),
	})
	.strict();

const externalAgentAllowedCapabilityTypes = new Set(["draft_run"]);

const unsafeExternalAgentSchemaFields = new Set([
	"rawpayload",
	"rawproviderpayload",
	"providerpayload",
	"phonee164",
	"phonenumber",
	"e164",
	"autosend",
	"sendnow",
	"sendmessage",
	"startjourney",
	"consentmutation",
	"optoutmutation",
]);

const canonicalizeExternalAgentSchemaKey = (key: string) =>
	key.toLowerCase().replace(/[^a-z0-9]/g, "");

const collectUnsafeExternalAgentSchemaFields = (
	value: unknown,
	path: string[] = [],
): string[] => {
	if (value === null || typeof value !== "object") {
		return [];
	}

	return Object.entries(value as Record<string, unknown>).flatMap(
		([key, child]) => {
			const currentPath = [...path, key];
			const unsafe = unsafeExternalAgentSchemaFields.has(
				canonicalizeExternalAgentSchemaKey(key),
			)
				? [currentPath.join(".")]
				: [];
			return [
				...unsafe,
				...collectUnsafeExternalAgentSchemaFields(child, currentPath),
			];
		},
	);
};

export const connectorManifestV1Schema = z
	.object({
		version: z.literal(CONNECTOR_MANIFEST_V1_VERSION),
		id: connectorIdSchema,
		name: z.string().trim().min(1).max(120),
		kind: connectorKindSchema,
		description: z.string().trim().min(1).max(1000).optional(),
		capabilities: z.array(connectorCapabilitySchema).min(1).max(50),
		actions: z.array(connectorActionSchema).max(100),
		events: z.array(connectorEventSchema).max(100),
		auth: connectorAuthSchema,
		endpoints: connectorEndpointsSchema.optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		const seenCapabilities = new Set<string>();
		for (const [index, capability] of value.capabilities.entries()) {
			if (seenCapabilities.has(capability.id)) {
				ctx.addIssue({
					code: "custom",
					message: `duplicate capability id ${capability.id}`,
					path: ["capabilities", index, "id"],
				});
			}
			seenCapabilities.add(capability.id);
		}

		const seenActions = new Set<string>();
		for (const [index, action] of value.actions.entries()) {
			if (seenActions.has(action.id)) {
				ctx.addIssue({
					code: "custom",
					message: `duplicate action id ${action.id}`,
					path: ["actions", index, "id"],
				});
			}
			seenActions.add(action.id);
		}

		const seenEvents = new Set<string>();
		for (const [index, event] of value.events.entries()) {
			if (seenEvents.has(event.id)) {
				ctx.addIssue({
					code: "custom",
					message: `duplicate event id ${event.id}`,
					path: ["events", index, "id"],
				});
			}
			seenEvents.add(event.id);
		}

		const capabilityIds = new Set(value.capabilities.map(({ id }) => id));
		for (const [index, action] of value.actions.entries()) {
			if (!capabilityIds.has(action.capabilityId)) {
				ctx.addIssue({
					code: "custom",
					message: `action ${action.id} references unknown capability ${action.capabilityId}`,
					path: ["actions", index, "capabilityId"],
				});
			}
		}

		if (value.kind !== "external_agent") {
			return;
		}

		for (const [index, capability] of value.capabilities.entries()) {
			if (
				!capability.draftOnly ||
				!capability.requiresHumanApproval ||
				!externalAgentAllowedCapabilityTypes.has(capability.type)
			) {
				ctx.addIssue({
					code: "custom",
					message:
						"External agent connectors must be draft-only and human-approved; Switchbord owns customer-visible side effects",
					path: ["capabilities", index],
				});
			}
		}

		for (const [index, action] of value.actions.entries()) {
			if (!action.draftOnly || !action.requiresHumanApproval) {
				ctx.addIssue({
					code: "custom",
					message:
						"External agent connector actions must be draft-only and human-approved",
					path: ["actions", index],
				});
			}

			const unsafeFields = collectUnsafeExternalAgentSchemaFields({
				inputSchema: action.inputSchema,
				outputSchema: action.outputSchema,
			});
			for (const unsafeField of unsafeFields) {
				ctx.addIssue({
					code: "custom",
					message: `unsafe external-agent schema field ${unsafeField}`,
					path: ["actions", index],
				});
			}
		}

		for (const [index, event] of value.events.entries()) {
			const unsafeFields = collectUnsafeExternalAgentSchemaFields({
				payloadSchema: event.payloadSchema,
			});
			for (const unsafeField of unsafeFields) {
				ctx.addIssue({
					code: "custom",
					message: `unsafe external-agent schema field ${unsafeField}`,
					path: ["events", index, "payloadSchema"],
				});
			}
		}
	});

const connectorChannelSchema = z
	.object({
		provider: z.enum(["whatsapp", "email", "sms", "web", "unknown"]),
		id: z.string().trim().min(1).max(200).optional(),
	})
	.strict();

const connectorConversationContextSchema = z
	.object({
		id: z.string().trim().min(1).max(200),
		channel: connectorChannelSchema,
		locale: z.string().trim().min(2).max(20).optional(),
		labelIds: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
	})
	.strict();

const connectorContactContextSchema = z
	.object({
		id: z.string().trim().min(1).max(200),
		displayName: z.string().trim().min(1).max(200).optional(),
		phoneE164: z.string().trim().min(5).max(32).optional(),
		phoneE164Redacted: z
			.string()
			.trim()
			.min(5)
			.max(32)
			.refine((value) => /[*•xX]/.test(value), {
				message: "phoneE164Redacted must be masked",
			})
			.refine((value) => value.replace(/\D/g, "").length <= 6, {
				message: "phoneE164Redacted must not expose raw phone digits",
			})
			.optional(),
		email: z.string().trim().email().max(320).optional(),
		emailSource: z.string().trim().min(1).max(80).optional(),
		emailOptOut: z.boolean().optional(),
		locale: z.string().trim().min(2).max(20).optional(),
	})
	.strict();

const connectorMessageContextSchema = z
	.object({
		id: z.string().trim().min(1).max(200),
		direction: z.enum(["inbound", "outbound", "internal"]),
		body: z.string().max(4096),
		createdAt: z.string().datetime(),
		templateName: z.string().trim().min(1).max(200).optional(),
		mediaSummary: z.string().trim().min(1).max(1000).optional(),
	})
	.strict();

const connectorAllowedActionSchema = z.enum([
	"draft_reply",
	"human_review",
	"tag_conversation",
	"tag_contact",
	"open_conversation",
	"start_journey_review_only",
]);

const connectorCampaignSummarySchema = z
	.object({
		source: z.enum(["ad", "campaign", "ctwa", "unknown"]).optional(),
		campaignName: z.string().trim().min(1).max(200).optional(),
		adName: z.string().trim().min(1).max(200).optional(),
		headline: z.string().trim().min(1).max(300).optional(),
		body: z.string().trim().min(1).max(1000).optional(),
		sourceUrl: z.string().url().max(1000).optional(),
	})
	.strict();

const connectorActiveInquiryMessageSchema = connectorMessageContextSchema
	.extend({
		senderLabel: z.string().trim().min(1).max(120).optional(),
		displayTime: z.string().trim().min(1).max(120).optional(),
		flowResponseText: z.string().trim().min(1).max(2000).optional(),
	})
	.strict();

const connectorActiveInquirySourceCardSchema = z
	.object({
		type: z
			.enum([
				"meta_ad",
				"meta_post",
				"organic_post",
				"campaign",
				"ctwa",
				"unknown",
			])
			.optional(),
		headline: z.string().trim().min(1).max(300).optional(),
		body: z.string().trim().min(1).max(4000).optional(),
		sourceUrl: z.string().url().max(1000).optional(),
		sourceId: z.string().trim().min(1).max(200).optional(),
		sourceTypeRaw: z.string().trim().min(1).max(120).optional(),
		campaignName: z.string().trim().min(1).max(200).optional(),
		adName: z.string().trim().min(1).max(200).optional(),
		adsetName: z.string().trim().min(1).max(200).optional(),
		creativeName: z.string().trim().min(1).max(200).optional(),
		utmCampaign: z.string().trim().min(1).max(200).optional(),
		utmContent: z.string().trim().min(1).max(200).optional(),
		enrichmentError: z.string().trim().min(1).max(200).optional(),
		firstSeenAt: z.string().datetime().optional(),
		lastEnrichedAt: z.string().datetime().optional(),
	})
	.strict();

const connectorActiveInquirySchema = z
	.object({
		version: z.literal("switchbord_active_inquiry_v1"),
		conversationTimezone: z.string().trim().min(1).max(80).optional(),
		latestInboundMessageId: z.string().trim().min(1).max(200).optional(),
		startedAtMessageId: z.string().trim().min(1).max(200).optional(),
		transcriptText: z.string().trim().min(1).max(60000).optional(),
		messages: z.array(connectorActiveInquiryMessageSchema).max(200).optional(),
		sourceCards: z
			.array(connectorActiveInquirySourceCardSchema)
			.max(20)
			.optional(),
	})
	.strict();

const isConnectorTravelContextIsoDate = (value: string) => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const [year, month, day] = value.split("-").map(Number);
	if (!year || !month || !day) return false;
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year &&
		date.getUTCMonth() === month - 1 &&
		date.getUTCDate() === day
	);
};

const connectorTravelContextDateSchema = z
	.string()
	.trim()
	.refine(isConnectorTravelContextIsoDate, "Expected YYYY-MM-DD calendar date");

const connectorTravelContextTripSchema = z
	.object({
		destination: z.string().trim().min(1).max(120).optional(),
		departureDate: connectorTravelContextDateSchema.optional(),
		returnDate: connectorTravelContextDateSchema.optional(),
		paxCount: z.number().int().min(0).max(64).optional(),
		pricePerPax: z.number().min(0).max(1_000_000).optional(),
		services: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
		statusName: z.string().trim().min(1).max(80).optional(),
	})
	.strict();

// Bounded, prompt-safe travel/customer context forwarded to GB-Agent for
// draft grounding. No names/surnames, document numbers, tax codes, addresses,
// phone numbers, or raw UDB/Flow payloads are permitted — the app-side
// sanitizer strips them and this schema enforces the ceiling.
const connectorCustomerTravelContextSchema = z
	.object({
		version: z.literal("gb_travel_context_v1"),
		promptSummary: z.string().trim().min(1).max(1500).optional(),
		operatorHighlights: z
			.array(z.string().trim().min(1).max(240))
			.max(5)
			.optional(),
		party: z
			.object({
				typicalPaxCount: z.number().int().min(0).max(64).optional(),
				adultsCount: z.number().int().min(0).max(64).optional(),
				childrenCount: z.number().int().min(0).max(64).optional(),
				childrenAges: z
					.array(z.number().int().min(0).max(120))
					.max(16)
					.optional(),
			})
			.strict()
			.optional(),
		preferences: z
			.object({
				flowDestinations: z
					.array(z.string().trim().min(1).max(120))
					.max(12)
					.optional(),
				flowNotes: z.string().trim().min(1).max(1000).optional(),
				confirmedDestinations: z
					.array(z.string().trim().min(1).max(120))
					.max(12)
					.optional(),
				quotedDestinations: z
					.array(z.string().trim().min(1).max(120))
					.max(12)
					.optional(),
				historicalDestinations: z
					.array(z.string().trim().min(1).max(120))
					.max(12)
					.optional(),
				preferredMonths: z
					.array(z.number().int().min(1).max(12))
					.max(12)
					.optional(),
				seasonality: z
					.array(z.string().trim().min(1).max(40))
					.max(8)
					.optional(),
			})
			.strict()
			.optional(),
		history: z
			.object({
				lastConfirmedTrip: connectorTravelContextTripSchema.optional(),
				recentQuotes: z
					.array(connectorTravelContextTripSchema)
					.max(5)
					.optional(),
			})
			.strict()
			.optional(),
		commercial: z
			.object({
				avgConfirmedPerPax: z.number().min(0).max(1_000_000).optional(),
				lastPerPax: z.number().min(0).max(1_000_000).optional(),
				budgetSignals: z
					.array(z.string().trim().min(1).max(80))
					.max(8)
					.optional(),
			})
			.strict()
			.optional(),
	})
	.strict();

export const connectorDraftRunRequestV1Schema = z
	.object({
		version: z.literal(CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION),
		connectorId: connectorIdSchema,
		actionId: connectorActionIdSchema,
		runId: z.string().trim().min(1).max(200),
		workspaceId: z.string().trim().min(1).max(200),
		conversation: connectorConversationContextSchema,
		contact: connectorContactContextSchema.optional(),
		messages: z.array(connectorMessageContextSchema).min(1).max(50),
		context: z
			.object({
				campaignId: z.string().trim().min(1).max(200).optional(),
				campaignRecipientId: z.string().trim().min(1).max(200).optional(),
				campaignSummary: connectorCampaignSummarySchema.optional(),
				activeInquiry: connectorActiveInquirySchema.optional(),
				allowedActions: z.array(connectorAllowedActionSchema).min(1).max(20),
				operatorInstructions: z.string().trim().min(1).max(2000).optional(),
				customerTravelContext: connectorCustomerTravelContextSchema.optional(),
				// Playground-parity switch: when true, GBCA skips its heuristic pre-gates
				// (checkout preflight / positive-options deterministic draft / deterministic
				// human-review keyword route) and runs the full read+search agent directly —
				// the same path that works when an operator pastes the chat into the GBCA
				// playground. Genuine safety gates (injection/unsafe-context) still apply.
				// Set by the Draft-with-me streaming proxy; off for the legacy queued path.
				fullAgentMode: z.boolean().optional(),
			})
			.strict(),
	})
	.strict();

// GBCA draft answers are NOT capped at the WhatsApp text-body limit (4096).
// This is the answer GBCA returns for operator REVIEW in the composer — long,
// multi-proposal replies (e.g. regional price sweeps) must survive validation
// so the operator sees the full draft. The actual outbound SEND is still bound
// by Meta's hard 4096-char text limit at the send route (sendMessageSchema.body
// in apps/app/.../messages/route.ts); a long draft is trimmed/split there, not
// here. 32000 is a generous safety ceiling (well within the Postgres text
// column + connector transport budget) rather than an unbounded string.
const GBCA_DRAFT_BODY_MAX = 32_000;

const connectorDraftSchema = z
	.object({
		body: z.string().trim().min(1).max(GBCA_DRAFT_BODY_MAX),
		language: z.string().trim().min(2).max(20).optional(),
		safeToAutoSend: z.literal(false, {
			error: "safeToAutoSend must be false for connector drafts",
		}),
		requiresHumanApproval: z.literal(true),
	})
	.strict();

const connectorEvidenceSchema = z
	.object({
		type: z.enum([
			"message",
			"conversation",
			"contact",
			"campaign",
			"campaign_recipient",
			"connector",
			"knowledge_base",
			"external_reference",
		]),
		id: z.string().trim().min(1).max(200),
		quote: z.string().trim().min(1).max(1000).optional(),
		url: z.string().url().optional(),
	})
	.strict();

const connectorProposedActionSchema = z
	.object({
		type: connectorAllowedActionSchema,
		label: z.string().trim().min(1).max(120).optional(),
		tagLabel: z.string().trim().min(1).max(120).optional(),
		journeyKey: z.string().trim().min(1).max(120).optional(),
		requiresHumanApproval: z.literal(true),
	})
	.strict();

export const connectorDraftRunResponseV1Schema = z
	.object({
		version: z.literal(CONNECTOR_DRAFT_RUN_RESPONSE_V1_VERSION),
		connectorId: connectorIdSchema,
		runId: z.string().trim().min(1).max(200),
		status: z.enum(["draft_created", "human_review", "no_reply", "error"]),
		draft: connectorDraftSchema.optional(),
		evidence: z.array(connectorEvidenceSchema).min(1).max(50),
		proposedActions: z.array(connectorProposedActionSchema).max(20).optional(),
		error: z.string().trim().min(1).max(1000).optional(),
		reviewRecommended: z.boolean().optional(),
	})
	.passthrough()
	.superRefine((value, ctx) => {
		if (value.status === "draft_created" && value.draft === undefined) {
			ctx.addIssue({
				code: "custom",
				message: "draft_created responses require a draft",
				path: ["draft"],
			});
		}

		if (value.status === "error" && value.error === undefined) {
			ctx.addIssue({
				code: "custom",
				message: "error responses require an error message",
				path: ["error"],
			});
		}
	});

export type ConnectorId = z.infer<typeof connectorIdSchema>;
export type ConnectorActionId = z.infer<typeof connectorActionIdSchema>;
export type ConnectorManifestV1 = z.infer<typeof connectorManifestV1Schema>;
export type ConnectorDraftRunRequestV1 = z.infer<
	typeof connectorDraftRunRequestV1Schema
>;
export type ConnectorDraftRunResponseV1 = z.infer<
	typeof connectorDraftRunResponseV1Schema
>;
