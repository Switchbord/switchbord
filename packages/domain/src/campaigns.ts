import { z } from "zod";
import { segmentDefinitionSchema } from "./segment";

export const FUTURA_CAMPAIGN_RESPONSE_BUTTON_IDS = [
	"futura_not_booked",
	"futura_already_booked",
	"marketing_opt_out",
	"V1_YES_PROPOSALS",
	"V2_CHECK",
	"V3_SAME_RESORT",
	"V4_SEND_SELECTION",
	"V6_FAMILY_YES",
	"V8_TAILORED",
	"V8_CALL_ME",
	"V10_SEND_IDEAS",
	"V11_CHECK_BONUS",
	"FUT14_SEND_2_IDEAS",
	"futura_quote_only",
	"FUT15_SHOW_OPTIONS",
	"FUT15_CALL_ELISA",
	"positive_quote_request",
	"positive_call_request",
	"not_this_year",
	"positive_update",
	"positive_proposals",
	"already_booked",
	"positive_options",
	"positive_searching",
	"think_later",
	"just_curious",
	"already_resolved",
] as const;

export const campaignAudienceDefinitionSchema = z
	.object({
		kind: z.enum(["all", "tags", "segment"]),
		tagIds: z.array(z.string().min(1)).optional(),
		tagLabels: z.array(z.string().min(1)).optional(),
		segment: segmentDefinitionSchema.optional(),
		snapshotAt: z.string().datetime({ offset: true }).optional(),
	})
	.refine((value) => value.kind !== "segment" || value.segment !== undefined, {
		message: "segment audience definitions require a segment",
		path: ["segment"],
	});

export const campaignTemplateVariableSchema = z
	.object({
		component: z.enum(["body"]),
		index: z.number().int().nonnegative(),
		source: z.enum(["contact.name", "contact.first_name", "literal"]),
		fallback: z.string().optional(),
		value: z.string().optional(),
	})
	.refine((value) => value.source !== "literal" || value.value !== undefined, {
		message: "literal template variables require a value",
		path: ["value"],
	});

export const campaignTemplateBindingSchema = z
	.object({
		templateId: z.string().min(1).optional(),
		templateName: z.string().min(1).optional(),
		locale: z.string().min(1),
		variables: z.array(campaignTemplateVariableSchema).default([]),
		runtimeComponents: z.array(z.record(z.string(), z.unknown())).optional(),
		sourceFirstNameColumn: z.string().min(1).optional(),
	})
	.refine(
		(value) =>
			value.templateId !== undefined || value.templateName !== undefined,
		{
			message: "templateBinding requires templateId or templateName",
			path: ["templateId"],
		},
	);

export const campaignResponseRouteActionSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("tag_contact"),
		tagId: z.string().min(1).optional(),
		tagLabel: z.string().min(1).optional(),
	}),
	z.object({
		type: z.literal("tag_conversation"),
		labelId: z.string().min(1).optional(),
		labelName: z.string().min(1).optional(),
	}),
	z.object({
		type: z.literal("open_conversation"),
		queue: z.string().min(1).optional(),
		assigneeId: z.string().min(1).optional(),
	}),
	z.object({
		type: z.literal("record_opt_out"),
		reason: z.string().min(1).optional(),
	}),
	z.object({
		type: z.literal("send_acknowledgement"),
		body: z.string().min(1).max(4096),
		allowAfterOptOut: z.boolean().optional(),
	}),
	z.object({
		type: z.literal("archive_conversation"),
		reason: z.string().min(1).optional(),
	}),
	z.object({
		type: z.literal("start_journey"),
		journeyId: z.string().min(1).optional(),
		journeyKey: z.string().min(1).optional(),
	}),
	z.object({
		type: z.literal("set_contact_attribute"),
		attribute: z.string().min(1),
		value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
	}),
]);

export const campaignResponseRouteSchema = z.object({
	label: z.string().min(1),
	actions: z.array(campaignResponseRouteActionSchema).min(1),
});

export const campaignResponseRoutesSchema = z
	.object(
		Object.fromEntries(
			FUTURA_CAMPAIGN_RESPONSE_BUTTON_IDS.map((buttonId) => [
				buttonId,
				campaignResponseRouteSchema.optional(),
			]),
		) as Record<
			(typeof FUTURA_CAMPAIGN_RESPONSE_BUTTON_IDS)[number],
			z.ZodOptional<typeof campaignResponseRouteSchema>
		>,
	)
	.strict();

export const campaignLaunchSafetySchema = z.object({
	requireDryRun: z.boolean().optional(),
	maxRecipients: z.number().int().positive().optional(),
	requireOptOutFooter: z.boolean().optional(),
	// BORD-700: when true, launch is blocked unless the latest completed
	// campaign safety preflight audit (BORD-701) for this campaign has zero hard
	// blocks and a recipient_set_hash matching the live queued recipient set.
	requireSafetyPreflight: z.boolean().optional(),
	/**
	 * Blocks staged/launchable campaign rows unless a rendered-body preview has
	 * been checked for leftover WhatsApp variable syntax / brace artifacts.
	 * This catches local-script render bugs such as `Ciao Maria}` before a
	 * customer message is queued.
	 */
	requireRenderedBodySanityCheck: z.boolean().optional(),
});

// Exact quick-reply labels supported for reviewed campaign opt-outs. A
// footer or substring (for example “Don’t stop”) is not sufficient.
const optOutLabels = new Set([
	"stop",
	"unsubscribe",
	"opt out",
	"opt-out",
	"do not contact me",
	"don't contact me",
	"stop promotions",
	"stop promozioni",
	"non contattatemi",
	"non contattarmi",
	"non contattarmi più",
	"darse de baja",
	"darme de baja",
	"no me contacten",
	"abmelden",
	"nicht mehr kontaktieren",
	"se désabonner",
	"me désabonner",
	"ne me contactez plus",
	"cancelar inscrição",
	"não me contate",
	"退订",
	"取消订阅",
	"停止",
]);
export const isCampaignOptOutLabel = (label: string) =>
	optOutLabels.has(label.trim().toLowerCase());

export const campaignMaterializationMetadataSchema = z.object({
	sourceCount: z.number().int().nonnegative().optional(),
	skippedMissingOptInCount: z.number().int().nonnegative().optional(),
	skippedDeletedCount: z.number().int().nonnegative().optional(),
	duplicatePhoneCount: z.number().int().nonnegative().optional(),
	materializedCount: z.number().int().nonnegative(),
	skippedOptOutCount: z.number().int().nonnegative(),
	invalidCount: z.number().int().nonnegative().optional(),
	duplicateCount: z.number().int().nonnegative(),
	materializedAt: z.string().datetime({ offset: true }),
});

export const campaignResponderAutomationSchema = z.object({
	enabled: z.boolean(),
	agentId: z.string().min(1).nullable().optional(),
	agentVersion: z.string().min(1).optional(),
	modelProvider: z
		.enum(["anthropic", "openai", "openrouter"])
		.nullable()
		.optional(),
	modelId: z.string().min(1).nullable().optional(),
	runtimeKind: z.enum(["internal", "external_switchbot"]).optional(),
	endpointUrl: z.string().url().optional(),
	mode: z.enum(["draft_only", "campaign_replies", "after_hours"]).optional(),
	draftOnly: z.literal(true),
});

export const campaignButtonReplyAutomationSchema = z.object({
	enabled: z.boolean(),
});

export const campaignMetadataV1Schema = z.object({
	audienceDefinition: campaignAudienceDefinitionSchema.optional(),
	templateBinding: campaignTemplateBindingSchema.optional(),
	responseRoutes: campaignResponseRoutesSchema.optional(),
	launchSafety: campaignLaunchSafetySchema.optional(),
	materialization: campaignMaterializationMetadataSchema.optional(),
	responderAutomation: campaignResponderAutomationSchema.optional(),
	buttonReplyAutomation: campaignButtonReplyAutomationSchema.optional(),
	// BORD-856: conversation-label names applied to every conversation touched
	// by campaign dispatch (existing or created mid-dispatch). Labels are
	// created on demand (workspace-scoped, default color) and linked
	// idempotently. Empty/absent = no labels.
	launchConversationLabels: z
		.array(z.string().trim().min(1).max(80))
		.max(10)
		.optional(),
});

export type CampaignAudienceDefinition = z.infer<
	typeof campaignAudienceDefinitionSchema
>;
export type CampaignTemplateVariable = z.infer<
	typeof campaignTemplateVariableSchema
>;
export type CampaignTemplateBinding = z.infer<
	typeof campaignTemplateBindingSchema
>;
export type CampaignResponseRouteAction = z.infer<
	typeof campaignResponseRouteActionSchema
>;
export type CampaignResponseRoute = z.infer<typeof campaignResponseRouteSchema>;
export type CampaignResponseRoutes = z.infer<
	typeof campaignResponseRoutesSchema
>;
export type CampaignLaunchSafety = z.infer<typeof campaignLaunchSafetySchema>;
export type CampaignMaterializationMetadata = z.infer<
	typeof campaignMaterializationMetadataSchema
>;
export type CampaignResponderAutomation = z.infer<
	typeof campaignResponderAutomationSchema
>;
export type CampaignButtonReplyAutomation = z.infer<
	typeof campaignButtonReplyAutomationSchema
>;
export type CampaignMetadataV1 = z.infer<typeof campaignMetadataV1Schema>;
