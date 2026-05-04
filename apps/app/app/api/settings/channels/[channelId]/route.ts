import { deactivateChannel, listChannels, updateChannel } from "@repo/database";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { workspaceChannelUpdateSchema } from "@/lib/settings-schemas";

type RouteContext = {
	readonly params: Promise<{ readonly channelId: string }>;
};

const mapSettingsError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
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
		const payload = workspaceChannelUpdateSchema.parse(await request.json());
		const channel = await updateChannel({ ...payload, workspaceId, channelId });
		const channels = await listChannels(workspaceId);
		return NextResponse.json({ channel, channels });
	} catch (error) {
		return mapSettingsError(error, "channel_update_failed");
	}
};

export const DELETE = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const channel = await deactivateChannel({ workspaceId, channelId });
		const channels = await listChannels(workspaceId);
		return NextResponse.json({ channel, channels });
	} catch (error) {
		return mapSettingsError(error, "channel_deactivate_failed");
	}
};
