import {
	createInboundWebhookConfig,
	type InboundWebhookMapping,
	listInboundWebhookConfigs,
	listInboundWebhookRuns,
	listTemplates,
	listWorkflowDefinitions,
} from "@repo/database";
import type { Template } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

const parseMapping = (value: unknown): InboundWebhookMapping | undefined => {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return undefined;
	}
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>).filter(
			(entry): entry is [string, string] =>
				typeof entry[1] === "string" && entry[1].length > 0,
		),
	);
};

const UNSAFE_MAPPING_SEGMENTS = new Set([
	"__proto__",
	"prototype",
	"constructor",
]);

const hasUnsafeMappingTarget = (mapping: InboundWebhookMapping): boolean =>
	Object.keys(mapping).some((target) =>
		target
			.split(".")
			.filter(Boolean)
			.some((segment) => UNSAFE_MAPPING_SEGMENTS.has(segment)),
	);

const rejectUnsafeMapping = (mapping: InboundWebhookMapping | undefined) => {
	if (mapping && hasUnsafeMappingTarget(mapping)) {
		return NextResponse.json(
			{ error: "invalid_mapping_target" },
			{ status: 400 },
		);
	}
	return null;
};

const rejectLiveEnablement = (body: Record<string, unknown>) => {
	if (body.isEnabled === true || body.dryRun === false) {
		return NextResponse.json(
			{ error: "live_enablement_requires_verified_dry_run" },
			{ status: 409 },
		);
	}
	return null;
};

const isApprovedUtilityTemplate = (template: Template): boolean =>
	template.status === "approved" &&
	template.category === "utility" &&
	!template.workspaceHidden;

export const GET = async () => {
	try {
		const { workspaceId } = await requireDeveloperConfigAccess();
		const [configs, runs, templates, workflows] = await Promise.all([
			listInboundWebhookConfigs(workspaceId),
			listInboundWebhookRuns({ workspaceId, limit: 20 }),
			listTemplates(200, 0, workspaceId),
			listWorkflowDefinitions({ workspaceId, limit: 100 }),
		]);
		const approvedUtilityTemplates = templates.filter(
			(template) =>
				template.status === "approved" &&
				template.category === "utility" &&
				!template.workspaceHidden,
		);

		return NextResponse.json({
			configs,
			runs,
			templates: approvedUtilityTemplates,
			workflows: workflows.filter(
				(workflow) => workflow.triggerType === "webhook",
			),
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "list_inbound_webhooks_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireDeveloperConfigAccess();
		const body = (await request.json()) as Record<string, unknown>;
		const liveError = rejectLiveEnablement(body);
		if (liveError) return liveError;
		const mapping = parseMapping(body.mapping);
		const mappingError = rejectUnsafeMapping(mapping);
		if (mappingError) return mappingError;
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!name) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}

		const templateName =
			typeof body.templateName === "string" && body.templateName.trim()
				? body.templateName.trim()
				: null;
		const templateLocale =
			typeof body.templateLocale === "string" && body.templateLocale.trim()
				? body.templateLocale.trim()
				: null;
		if (!templateName) {
			return NextResponse.json({ error: "template_required" }, { status: 400 });
		}
		const templates = await listTemplates(200, 0, workspaceId);
		const selectedTemplate = templates.find(
			(template) =>
				template.name === templateName &&
				(templateLocale ? template.locale === templateLocale : true),
		);
		if (!selectedTemplate || !isApprovedUtilityTemplate(selectedTemplate)) {
			return NextResponse.json(
				{ error: "template_not_approved_utility" },
				{ status: 400 },
			);
		}
		const workflowId =
			typeof body.workflowId === "string" && body.workflowId.trim()
				? body.workflowId.trim()
				: null;
		const actionType =
			typeof body.actionType === "string" &&
			body.actionType === "missed_call_recovery"
				? "missed_call_recovery"
				: "transactional_template_send";
		if (workflowId) {
			const workflows = await listWorkflowDefinitions({
				workspaceId,
				limit: 100,
			});
			const expectedTriggerType =
				actionType === "missed_call_recovery" ? "call_missed" : "webhook";
			const workflow = workflows.find(
				(candidate) => candidate.id === workflowId,
			);
			if (!workflow || workflow.triggerType !== expectedTriggerType) {
				return NextResponse.json(
					{ error: "workflow_not_found" },
					{ status: 400 },
				);
			}
		}

		const result = await createInboundWebhookConfig({
			workspaceId,
			createdBy: userId,
			name,
			templateName,
			templateLocale,
			channelId:
				typeof body.channelId === "string" && body.channelId.trim()
					? body.channelId.trim()
					: null,
			mapping,
			allowedTemplateNames: [selectedTemplate.name],
			dryRun: true,
			isEnabled: false,
			workflowId,
			actionType,
		});

		return NextResponse.json(result);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{ error: "create_inbound_webhook_failed" },
			{ status: 400 },
		);
	}
};
