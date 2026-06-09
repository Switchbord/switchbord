import {
	createAdminClient,
	getMetaCapiHealthSummary,
	resolveMetaCapiBindingForChannel,
	upsertMetaCapiBindingInSupabase,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

type RouteContext = {
	readonly params: Promise<{ readonly channelId: string }>;
};

const bindingSchema = z.object({
	datasetId: z.string().trim().min(1),
	providerAccountId: z.string().trim().min(1).nullable().optional(),
	pageId: z.string().trim().min(1).nullable().optional(),
	wabaId: z.string().trim().min(1).nullable().optional(),
	phoneNumberId: z.string().trim().min(1).nullable().optional(),
	eventSourceUrl: z.url().nullable().optional(),
	testEventCode: z.string().trim().min(1).nullable().optional(),
	enabled: z.boolean().optional(),
	dryRun: z.boolean().optional(),
	allowedEventNames: z
		.array(z.enum(["Lead", "QuoteRequested", "Purchase", "QualifiedLead"]))
		.optional(),
});

const clientSafeErrorCode = (error: unknown, fallback: string): string => {
	if (!(error instanceof Error)) return fallback;
	if (
		error.message.startsWith("meta_capi_") ||
		error.message === "test_event_code_required_before_production_send"
	) {
		return error.message;
	}
	return fallback;
};

const mapSettingsError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof z.ZodError) {
		return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
	}
	return NextResponse.json(
		{ error: clientSafeErrorCode(error, fallback) },
		{ status: 400 },
	);
};

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const admin = createAdminClient();
		const health = await getMetaCapiHealthSummary(admin, {
			workspaceId,
			channelId,
		});
		return NextResponse.json({ health });
	} catch (error) {
		return mapSettingsError(error, "meta_capi_health_failed");
	}
};

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const payload = bindingSchema.parse(await request.json());
		if (
			payload.enabled === true &&
			payload.dryRun === false &&
			!payload.testEventCode
		) {
			return NextResponse.json(
				{ error: "test_event_code_required_before_production_send" },
				{ status: 400 },
			);
		}
		const productionSend = payload.enabled === true && payload.dryRun === false;
		const admin = createAdminClient();
		const currentBinding = productionSend
			? await resolveMetaCapiBindingForChannel(admin, {
					workspaceId,
					channelId,
					includeDisabled: true,
				})
			: null;
		const binding = await upsertMetaCapiBindingInSupabase(admin, {
			workspaceId,
			channelId,
			datasetId: payload.datasetId,
			providerAccountId: payload.providerAccountId,
			pageId: payload.pageId,
			wabaId: payload.wabaId,
			phoneNumberId: payload.phoneNumberId,
			eventSourceUrl: payload.eventSourceUrl,
			testEventCode: payload.testEventCode,
			enabled: payload.enabled,
			dryRun: payload.dryRun,
			allowedEventNames: payload.allowedEventNames,
			healthStatus: currentBinding?.healthStatus,
			lastVerifiedAt: currentBinding?.lastVerifiedAt,
		});
		const health = await getMetaCapiHealthSummary(admin, {
			workspaceId,
			channelId,
		});
		return NextResponse.json({ binding, health });
	} catch (error) {
		return mapSettingsError(error, "meta_capi_binding_update_failed");
	}
};
