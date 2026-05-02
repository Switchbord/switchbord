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

export const PATCH = async (
	request: Request,
	{ params }: { params: Promise<{ configId: string }> },
) => {
	try {
		const { workspaceId } = await requireDeveloperConfigAccess();
		const { configId } = await params;
		const body = (await request.json()) as Record<string, unknown>;
		const liveError = rejectLiveEnablement(body);
		if (liveError) return liveError;
		const mapping = parseMapping(body.mapping);
		const mappingError = rejectUnsafeMapping(mapping);
		if (mappingError) return mappingError;
		const config = await updateInboundWebhookConfig(configId, workspaceId, {
			name: typeof body.name === "string" ? body.name.trim() : undefined,
			isEnabled: undefined,
			dryRun: undefined,
			channelId:
				typeof body.channelId === "string"
					? body.channelId.trim() || null
					: undefined,
			templateName: undefined,
			templateLocale: undefined,
			mapping,
			allowedTemplateNames: undefined,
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
