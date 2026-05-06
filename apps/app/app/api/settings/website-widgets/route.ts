import {
	createWebsiteWidgetChannelForWorkspace,
	listWebsiteWidgetChannelsForWorkspace,
} from "@repo/database";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { websiteWidgetCreateSchema } from "@/lib/settings-schemas";

const isDuplicateSlugError = (error: Error) =>
	error.message.includes("website_widget_channels_slug") ||
	error.message.includes("duplicate key value") ||
	error.message.includes("slug_key");

const mapSettingsError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof ZodError) {
		return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
	}
	if (error instanceof Error && isDuplicateSlugError(error)) {
		return NextResponse.json({ error: "widget_slug_taken" }, { status: 409 });
	}
	return NextResponse.json(
		{ error: error instanceof Error ? error.message : fallback },
		{ status: 400 },
	);
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const widgets = await listWebsiteWidgetChannelsForWorkspace(workspaceId);
		return NextResponse.json({ widgets });
	} catch (error) {
		return mapSettingsError(error, "website_widgets_list_failed");
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const payload = websiteWidgetCreateSchema.parse(await request.json());
		const title = payload.settings?.title ?? payload.displayName;
		const widget = await createWebsiteWidgetChannelForWorkspace({
			workspaceId,
			displayName: payload.displayName,
			slug: payload.slug,
			allowedOrigins: payload.allowedOrigins,
			isEnabled: payload.isEnabled,
			theme: {
				accent: payload.theme?.accentColor ?? "#059669",
				accentColor: payload.theme?.accentColor ?? "#059669",
				position: payload.theme?.position ?? "right",
			},
			settings: {
				title,
				welcomeMessage:
					payload.settings?.welcomeMessage ?? "Hi — how can we help?",
			},
			identityMode: payload.identityMode,
			identityRequired: payload.identityRequired,
			identityIssuer: payload.identityIssuer,
			identityAudience: payload.identityAudience,
			identityTokenTtlSeconds: payload.identityTokenTtlSeconds,
		});
		const widgets = await listWebsiteWidgetChannelsForWorkspace(workspaceId);
		return NextResponse.json({ widget, widgets }, { status: 201 });
	} catch (error) {
		return mapSettingsError(error, "website_widget_create_failed");
	}
};
