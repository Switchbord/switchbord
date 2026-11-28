import { getSettingsOverview, updateChannelSettings } from "@repo/database";
import { NextResponse } from "next/server";
import {
	metaIdVerificationResponse,
	phoneRoutingConflictResponse,
} from "@/lib/channel-identity-http";
import {
	saveWithOwnershipProof,
	verifyChannelIdentityChange,
} from "@/lib/meta-phone-ownership";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { channelSettingsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const payload = channelSettingsSchema.parse(await request.json());
		// A changed phone number ID / WABA ID is verified with the workspace's
		// own Meta token before it is saved (see meta-phone-ownership.ts).
		const current = await getSettingsOverview(workspaceId);
		const identity = await verifyChannelIdentityChange({
			workspaceId,
			current: {
				phoneNumberId: current.channel.phoneNumberId,
				wabaId: current.channel.wabaId,
			},
			next: { phoneNumberId: payload.phoneNumberId, wabaId: payload.wabaId },
		});
		if (!identity.ok) {
			return metaIdVerificationResponse(identity);
		}
		const saved = await saveWithOwnershipProof({
			workspaceId,
			identity: {
				phoneNumberId: payload.phoneNumberId,
				wabaId: payload.wabaId,
			},
			proof: identity.verifiedPhoneOwnership,
			save: (proof) =>
				updateChannelSettings({
					...payload,
					workspaceId,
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
				error: error instanceof Error ? error.message : "channel_update_failed",
			},
			{ status: 400 },
		);
	}
};
