import {
	createInboundWebhookConfig,
	type InboundWebhookMapping,
	listInboundWebhookConfigs,
	listInboundWebhookRuns,
	listTemplates,
} from "@repo/database";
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

const parseList = (value: unknown): string[] | undefined => {
	if (Array.isArray(value)) {
		return value.filter((entry): entry is string => typeof entry === "string");
	}
	if (typeof value === "string") {
		return value
			.split(",")
			.map((entry) => entry.trim())
			.filter(Boolean);
	}
	return undefined;
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireDeveloperConfigAccess();
		const [configs, runs, templates] = await Promise.all([
			listInboundWebhookConfigs(workspaceId),
			listInboundWebhookRuns({ workspaceId, limit: 20 }),
			listTemplates(200, 0, workspaceId),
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
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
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
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!name) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}

		const result = await createInboundWebhookConfig({
			workspaceId,
			createdBy: userId,
			name,
			templateName:
				typeof body.templateName === "string" && body.templateName.trim()
					? body.templateName.trim()
					: null,
			templateLocale:
				typeof body.templateLocale === "string" && body.templateLocale.trim()
					? body.templateLocale.trim()
					: null,
			channelId:
				typeof body.channelId === "string" && body.channelId.trim()
					? body.channelId.trim()
					: null,
			mapping: parseMapping(body.mapping),
			allowedTemplateNames: parseList(body.allowedTemplateNames),
			dryRun: typeof body.dryRun === "boolean" ? body.dryRun : true,
			isEnabled: typeof body.isEnabled === "boolean" ? body.isEnabled : false,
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
