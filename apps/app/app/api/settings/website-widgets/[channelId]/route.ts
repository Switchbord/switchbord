import {
	listWebsiteWidgetChannelsForWorkspace,
	updateWebsiteWidgetChannelForWorkspace,
} from "@repo/database";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { websiteWidgetUpdateSchema } from "@/lib/settings-schemas";

type RouteContext = {
	readonly params: Promise<{ readonly channelId: string }>;
};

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
	if (
		error instanceof Error &&
		error.message === "workspace_channel_not_found"
	) {
		return NextResponse.json({ error: "widget_not_found" }, { status: 404 });
	}
	if (error instanceof Error && isDuplicateSlugError(error)) {
		return NextResponse.json({ error: "widget_slug_taken" }, { status: 409 });
	}
	return NextResponse.json(
		{ error: error instanceof Error ? error.message : fallback },
		{ status: 400 },
	);
};

export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const payload = websiteWidgetUpdateSchema.parse(await request.json());
		const widget = await updateWebsiteWidgetChannelForWorkspace({
			...payload,
			...(payload.theme
				? {
						theme: {
							accent: payload.theme.accentColor,
							accentColor: payload.theme.accentColor,
							position: payload.theme.position,
						},
					}
				: {}),
			workspaceId,
			channelId,
		});
		const widgets = await listWebsiteWidgetChannelsForWorkspace(workspaceId);
		return NextResponse.json({ widget, widgets });
	} catch (error) {
		return mapSettingsError(error, "website_widget_update_failed");
	}
};
