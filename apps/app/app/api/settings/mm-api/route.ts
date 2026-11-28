import { getSettingsOverview, updateChannelSettings } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	metaIdVerificationResponse,
	phoneRoutingConflictResponse,
} from "@/lib/channel-identity-http";
import { saveWithOwnershipProof } from "@/lib/meta-phone-ownership";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

// BORD-369: PATCH handler for MM API channel settings
// Accepts marketing_send_mode and mm_api_message_activity_sharing.

const mmApiSettingsSchema = z.object({
	marketing_send_mode: z
		.enum(["cloud_api", "mm_api", "mm_api_strict"])
		.optional(),
	mm_api_message_activity_sharing: z.boolean().optional(),
});

export const PATCH = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const body = mmApiSettingsSchema.parse(await request.json());

		// Read current settings so we can merge with the full update payload
		const current = await getSettingsOverview(workspaceId);
		// The ids are unchanged; a channel whose number nobody routes yet still
		// needs the Meta proof to be saved (F4), asked for on demand.
		const saved = await saveWithOwnershipProof({
			workspaceId,
			identity: {
				phoneNumberId: current.channel.phoneNumberId,
				wabaId: current.channel.wabaId,
			},
			save: (proof) =>
				updateChannelSettings({
					workspaceId,
					displayName: current.channel.displayName,
					isActive: current.channel.isActive,
					phoneNumberId: current.channel.phoneNumberId,
					wabaId: current.channel.wabaId,
					phoneNumberE164: current.channel.phoneNumberE164,
					...(body.marketing_send_mode !== undefined && {
						marketingSendMode: body.marketing_send_mode,
					}),
					...(body.mm_api_message_activity_sharing !== undefined && {
						mmApiMessageActivitySharing: body.mm_api_message_activity_sharing,
					}),
					...(proof ? { verifiedPhoneOwnership: proof } : {}),
				}),
		});
		if (!saved.ok) {
			return metaIdVerificationResponse(saved);
		}

		return NextResponse.json({ overview: saved.value });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		const conflict = phoneRoutingConflictResponse(error);
		if (conflict) return conflict;
		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "mm_api_settings_update_failed",
			},
			{ status: 400 },
		);
	}
};
