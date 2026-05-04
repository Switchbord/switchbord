import { createChannel, listChannels } from "@repo/database";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { workspaceChannelCreateSchema } from "@/lib/settings-schemas";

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

export const GET = async () => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const channels = await listChannels(workspaceId);
		return NextResponse.json({ channels });
	} catch (error) {
		return mapSettingsError(error, "channels_list_failed");
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const payload = workspaceChannelCreateSchema.parse(await request.json());
		const channel = await createChannel({ ...payload, workspaceId });
		const channels = await listChannels(workspaceId);
		return NextResponse.json({ channel, channels }, { status: 201 });
	} catch (error) {
		return mapSettingsError(error, "channel_create_failed");
	}
};
