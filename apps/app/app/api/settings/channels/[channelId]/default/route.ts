import { listChannels, setDefaultChannel } from "@repo/database";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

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

export const POST = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const channel = await setDefaultChannel({ workspaceId, channelId });
		const channels = await listChannels(workspaceId);
		return NextResponse.json({ channel, channels });
	} catch (error) {
		return mapSettingsError(error, "channel_default_failed");
	}
};
