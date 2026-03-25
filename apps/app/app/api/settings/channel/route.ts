import { updateChannelSettings } from "@repo/database";
import { NextResponse } from "next/server";
import { channelSettingsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const payload = channelSettingsSchema.parse(await request.json());
		const overview = await updateChannelSettings(payload);

		return NextResponse.json({ overview });
	} catch (error) {
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "channel_update_failed",
			},
			{ status: 400 },
		);
	}
};
