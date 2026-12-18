import { createCampaign } from "@repo/database";
import {
	campaignAudienceDefinitionSchema,
	campaignLaunchSafetySchema,
	campaignMetadataV1Schema,
	campaignTemplateBindingSchema,
	FUTURA_CAMPAIGN_RESPONSE_BUTTON_IDS,
	segmentDefinitionSchema,
	segmentFilterSchema,
} from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { verifyWorkspaceImageHeaderLinks } from "@/lib/template-image-header-verification";

// BODY values are built from the binding at dispatch. Never accept a raw
// override or a provider media id in place of a verified workspace asset.
const imageHeaderSchema = z.strictObject({
	type: z.literal("header"),
	parameters: z.tuple([
		z.strictObject({
			type: z.literal("image"),
			image: z.strictObject({
				link: z.url({ protocol: /^https?$/ }).refine((link) => {
					const url = URL.canParse(link) ? new URL(link) : null;
					return url && !url.username && !url.password;
				}),
			}),
		}),
	]),
});
// Binding validation compares this payload against the approved button's
// original index, exact text and the narrower composer action allowlist.
const quickReplySchema = z.strictObject({
	type: z.literal("button"),
	sub_type: z.literal("quick_reply"),
	index: z.number().int().min(0).max(9),
	parameters: z.tuple([
		z.strictObject({
			type: z.literal("payload"),
			payload: z.enum(FUTURA_CAMPAIGN_RESPONSE_BUTTON_IDS),
		}),
	]),
});
const runtimeComponentsSchema = z
	.array(z.discriminatedUnion("type", [imageHeaderSchema, quickReplySchema]))
	.max(11)
	.refine((items) => items.every((c, i) => c.type !== "header" || i === 0))
	.optional();

// Do not let the general-purpose metadata parser strip an exclusion or
// reinterpret a renamed label as today's audience. Unknown clauses must
// block creation before anything (including an asset) is persisted.
const idList = z.array(z.string().regex(/^\S+$/)).min(1);
const snapshotAt = campaignAudienceDefinitionSchema.shape.snapshotAt;
const filterSchema = segmentFilterSchema
	.strict()
	.refine(({ field, operator, value }) => {
		if (field === "tag_ids")
			return operator === "in" && idList.safeParse(value).success;
		if (typeof value !== "string" || !value.trim()) return false;
		switch (field) {
			case "name":
				return ["equals", "starts_with", "contains"].includes(operator);
			case "phone":
				return ["equals", "starts_with"].includes(operator);
			case "custom_fields":
				return ["equals", "contains", "gt", "lt"].includes(operator);
			default:
				return false;
		}
	});
const audienceSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("all"), snapshotAt }),
	z.strictObject({
		kind: z.literal("tags"),
		tagIds: idList,
		tagLabels: campaignAudienceDefinitionSchema.shape.tagLabels,
		snapshotAt,
	}),
	z.strictObject({
		kind: z.literal("segment"),
		segment: segmentDefinitionSchema
			.extend({ filters: z.array(filterSchema).min(1) })
			.strict(),
		snapshotAt,
	}),
]);

const createCampaignSchema = campaignMetadataV1Schema
	.strict()
	.extend({
		// Legacy clients may echo this. Only the session supplies the workspace.
		workspaceId: z.string().optional(),
		// Discard any legacy client claim; only the verifier below can attest an image.
		verifiedHeaderImage: z
			.unknown()
			.optional()
			.transform(() => undefined),
		audienceDefinition: audienceSchema.optional(),
		launchSafety: campaignLaunchSafetySchema.strict().optional(),
		name: z.string().trim().min(1).max(200),
		channelId: z.string().regex(/^\S+$/).optional(),
		selectionToken: z
			.string()
			.regex(/^[a-f0-9]{64}$/)
			.optional(),
		templateId: z.string().regex(/^\S+$/).nullish(),
		templateBinding: campaignTemplateBindingSchema
			.safeExtend({ runtimeComponents: runtimeComponentsSchema })
			.optional(),
		audience: z.string().optional(),
		scheduledAt: z.null().optional(),
		sendStartAt: z.null().optional(),
		send_start_at: z.null().optional(),
	})
	.refine(
		({ channelId, selectionToken }) =>
			Boolean(channelId) === Boolean(selectionToken),
		{
			path: ["selectionToken"],
			message: "Refresh the sender and template selection",
		},
	)
	.refine(
		({ templateId, templateBinding }) => {
			const boundId = templateBinding?.templateId;
			return (
				Boolean((templateId ?? boundId)?.trim()) &&
				(!templateId || !boundId || templateId === boundId)
			);
		},
		{ path: ["templateId"], message: "Choose one exact template" },
	);

/**
 * POST /api/campaigns
 * Create an inert draft. Scheduling and release are separate actions.
 * workspaceId is resolved from the authenticated session.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess({
			existingMembershipOnly: true,
			preloadAppShell: false,
		});
		const raw = await request.json().catch(() => ({}));
		const payload = createCampaignSchema.parse(raw);

		// BORD-622: campaign-sent IMAGE-header templates must reference a
		// workspace-owned asset (workspace-assets / workspace-attachments) with a
		// JPEG/PNG MIME — same gate the inbox send route applies.
		const runtimeComponents = payload.templateBinding?.runtimeComponents;
		await verifyWorkspaceImageHeaderLinks({
			workspaceId,
			components: runtimeComponents,
			appOrigin: new URL(request.url).origin,
		});
		const verifiedLink = runtimeComponents?.find(
			(component) => component.type === "header",
		)?.parameters[0].image.link;

		const metadata = campaignMetadataV1Schema.parse({
			audienceDefinition: payload.audienceDefinition,
			templateBinding: payload.templateBinding,
			responseRoutes: payload.responseRoutes,
			launchConversationLabels: payload.launchConversationLabels,
			launchSafety:
				payload.channelId && payload.templateBinding
					? { ...payload.launchSafety, requireRenderedBodySanityCheck: true }
					: payload.launchSafety,
		});
		const hasMetadata = Object.values(metadata).some(
			(value) => value !== undefined,
		);

		const campaign = await createCampaign({
			workspaceId,
			verifiedHeaderImage: verifiedLink
				? { workspaceId, link: verifiedLink }
				: undefined,
			channelId: payload.channelId,
			selectionToken: payload.selectionToken,
			name: payload.name,
			templateId: payload.templateId ?? payload.templateBinding?.templateId,
			audience:
				payload.audience ?? payload.audienceDefinition?.kind ?? "unspecified",
			sendStartAt: null,
			metadata: hasMetadata ? metadata : undefined,
		});

		return NextResponse.json({ campaign }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof z.ZodError) {
			return NextResponse.json(
				{ error: "validation_error", issues: error.issues },
				{ status: 400 },
			);
		}
		if (
			error instanceof Error &&
			[
				"campaign_sender_unavailable",
				"campaign_selection_stale",
				"campaign_template_unavailable",
				"campaign_template_components_invalid",
			].includes(error.message)
		) {
			return NextResponse.json({ error: error.message }, { status: 409 });
		}
		if (
			error instanceof Error &&
			error.message === "image_header_asset_not_found"
		) {
			return NextResponse.json(
				{
					error: "image_header_asset_not_found",
					hint: "Choose an image from this workspace's asset library before launching the campaign.",
				},
				{ status: 400 },
			);
		}
		if (
			error instanceof Error &&
			error.message === "unsupported_image_header_mime"
		) {
			return NextResponse.json(
				{
					error: "unsupported_image_header_mime",
					hint: "WhatsApp template header images must be JPEG or PNG.",
				},
				{ status: 400 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{ error: "campaign_create_failed" },
			{ status: 500 },
		);
	}
};
