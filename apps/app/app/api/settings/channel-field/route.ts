import { getSettingsOverview, updateChannelSettings } from "@repo/database";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { z } from "zod";

const fieldSchema = z.object({
	field: z.enum([
		"displayName",
		"phoneNumberId",
		"wabaId",
		"phoneNumberE164",
		"isActive",
	]),
	value: z.union([z.string().trim(), z.boolean()]),
});

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { field, value } = fieldSchema.parse(await request.json());

		// Read current settings, merge the changed field, then save all
		const current = await getSettingsOverview(workspaceId);
		const merged = {
			displayName: current.channel.displayName,
			isActive: current.channel.isActive,
			phoneNumberId: current.channel.phoneNumberId,
			wabaId: current.channel.wabaId,
			phoneNumberE164: current.channel.phoneNumberE164,
			workspaceId,
			[field]: value,
		};

		const overview = await updateChannelSettings(merged);
		return NextResponse.json({ overview });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "field_update_failed" },
			{ status: 400 },
		);
	}
};
