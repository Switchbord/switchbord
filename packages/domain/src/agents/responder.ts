import { z } from "zod";

export const RESPONDER_OUTPUT_V1_VERSION = "responder_output_v1" as const;

/**
 * These routes are draft-only finalizer instructions. They intentionally do not
 * include any autonomous send/action route; downstream code may create operator
 * drafts or human-review markers only.
 */
export const RESPONDER_ROUTES = [
	"draft_reply",
	"human_review",
	"no_reply",
	"opt_out",
] as const;

export const RESPONDER_DRAFT_ROUTES = ["draft_reply"] as const;

export const responderRouteSchema = z.enum(RESPONDER_ROUTES);

export const responderIntentSchema = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.regex(/^[a-z][a-z0-9_:-]*$/, {
		message:
			"intent must be a stable lowercase identifier, not free-form instructions",
	});

export const responderConfidenceSchema = z.number().finite().min(0).max(1);

export const responderQualificationStatusSchema = z.enum([
	"qualified",
	"unqualified",
	"unknown",
]);

export const responderInterestLevelSchema = z.enum([
	"high",
	"medium",
	"low",
	"none",
	"unknown",
]);

export const responderBookingStatusSchema = z.enum([
	"not_booked",
	"already_booked",
	"cancelled",
	"unknown",
]);

export const responderQualificationSchema = z
	.object({
		status: responderQualificationStatusSchema,
		interestLevel: responderInterestLevelSchema,
		bookingStatus: responderBookingStatusSchema,
		requestedFollowUp: z.boolean(),
		reasons: z.array(z.string().trim().min(1).max(500)).max(10),
		destination: z.string().trim().min(1).max(120).optional(),
		dateWindow: z.string().trim().min(1).max(160).optional(),
		partySize: z.number().int().positive().max(100).optional(),
		budget: z.string().trim().min(1).max(120).optional(),
	})
	.strict();

export const responderHandoffReasonSchema = z.enum([
	"none",
	"low_confidence",
	"needs_human",
	"ambiguous_attribution",
	"opt_out",
	"policy",
	"unsupported_request",
	"sensitive",
]);

export const responderHandoffSchema = z
	.object({
		required: z.boolean(),
		reason: responderHandoffReasonSchema,
		note: z.string().trim().min(1).max(1000).optional(),
	})
	.strict()
	.refine((value) => value.required || value.reason === "none", {
		message: "handoff reason must be none when handoff is not required",
		path: ["reason"],
	})
	.refine((value) => !value.required || value.reason !== "none", {
		message: "required handoff must include a concrete reason",
		path: ["reason"],
	});

export const responderEvidenceRefSchema = z
	.object({
		type: z.enum([
			"message",
			"conversation",
			"contact",
			"campaign",
			"campaign_recipient",
			"template",
			"operator_note",
		]),
		id: z.string().trim().min(1).max(200),
		quote: z.string().trim().min(1).max(1000).optional(),
	})
	.strict();

// GBCA / responder draft answers are for operator REVIEW and are not bound by
// the WhatsApp text-body limit (4096). The outbound SEND enforces Meta's hard
// 4096 cap separately (sendMessageSchema.body). Keep a generous safety ceiling
// (32000) instead of an unbounded string so a runaway generation still fails
// closed. Must stay in sync with GBCA_DRAFT_BODY_MAX in domain/integrations.ts.
const replyDraftSchema = z.string().trim().min(1).max(32_000);

const baseResponderOutputV1Schema = z
	.object({
		version: z.literal(RESPONDER_OUTPUT_V1_VERSION),
		route: responderRouteSchema,
		intent: responderIntentSchema,
		confidence: responderConfidenceSchema,
		replyDraft: replyDraftSchema.optional(),
		qualification: responderQualificationSchema,
		handoff: responderHandoffSchema,
		evidenceRefs: z.array(responderEvidenceRefSchema).min(1).max(25),
	})
	.strict();

export const responderOutputV1Schema = baseResponderOutputV1Schema.superRefine(
	(value, ctx) => {
		if (
			RESPONDER_DRAFT_ROUTES.includes(
				value.route as (typeof RESPONDER_DRAFT_ROUTES)[number],
			) &&
			value.replyDraft === undefined
		) {
			ctx.addIssue({
				code: "custom",
				message: "replyDraft is required for draft reply routes",
				path: ["replyDraft"],
			});
		}

		if (value.route === "human_review" && !value.handoff.required) {
			ctx.addIssue({
				code: "custom",
				message: "human review routes require handoff.required",
				path: ["handoff", "required"],
			});
		}

		if (value.route === "opt_out" && value.handoff.reason !== "opt_out") {
			ctx.addIssue({
				code: "custom",
				message: "opt out routes require an opt_out handoff reason",
				path: ["handoff", "reason"],
			});
		}
	},
);

export type ResponderRoute = z.infer<typeof responderRouteSchema>;
export type ResponderIntent = z.infer<typeof responderIntentSchema>;
export type ResponderConfidence = z.infer<typeof responderConfidenceSchema>;
export type ResponderQualificationStatus = z.infer<
	typeof responderQualificationStatusSchema
>;
export type ResponderInterestLevel = z.infer<
	typeof responderInterestLevelSchema
>;
export type ResponderBookingStatus = z.infer<
	typeof responderBookingStatusSchema
>;
export type ResponderQualification = z.infer<
	typeof responderQualificationSchema
>;
export type ResponderHandoffReason = z.infer<
	typeof responderHandoffReasonSchema
>;
export type ResponderHandoff = z.infer<typeof responderHandoffSchema>;
export type ResponderEvidenceRef = z.infer<typeof responderEvidenceRefSchema>;
export type ResponderOutputV1 = z.infer<typeof responderOutputV1Schema>;
