import {
	deleteInboundWebhookConfig,
	type InboundWebhookMapping,
	updateInboundWebhookConfig,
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

export const PATCH = async (
	request: Request,
	{ params }: { params: Promise<{ configId: string }> },
) => {
	try {
		const { workspaceId } = await requireDeveloperConfigAccess();
		const { configId } = await params;
		const body = (await request.json()) as Record<string, unknown>;
		const config = await updateInboundWebhookConfig(configId, workspaceId, {
			name: typeof body.name === "string" ? body.name.trim() : undefined,
			isEnabled:
				typeof body.isEnabled === "boolean" ? body.isEnabled : undefined,
			dryRun: typeof body.dryRun === "boolean" ? body.dryRun : undefined,
			channelId:
				typeof body.channelId === "string"
					? body.channelId.trim() || null
					: undefined,
			templateName:
				typeof body.templateName === "string"
					? body.templateName.trim() || null
					: undefined,
			templateLocale:
				typeof body.templateLocale === "string"
					? body.templateLocale.trim() || null
					: undefined,
			mapping: parseMapping(body.mapping),
			allowedTemplateNames: parseList(body.allowedTemplateNames),
		});

		return NextResponse.json({ config });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{ error: "update_inbound_webhook_failed" },
			{ status: 400 },
		);
	}
};

export const DELETE = async (
	_request: Request,
	{ params }: { params: Promise<{ configId: string }> },
) => {
	try {
		const { workspaceId } = await requireDeveloperConfigAccess();
		const { configId } = await params;
		await deleteInboundWebhookConfig(configId, workspaceId);
		return NextResponse.json({ deleted: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{ error: "delete_inbound_webhook_failed" },
			{ status: 400 },
		);
	}
};
