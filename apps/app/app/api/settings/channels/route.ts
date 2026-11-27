import { createChannel, listChannels } from "@repo/database";
import { NextResponse } from "next/server";
import {
	metaIdVerificationResponse,
	phoneRoutingConflictResponse,
} from "@/lib/channel-identity-http";
import { verifyChannelIdentityChange } from "@/lib/meta-phone-ownership";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { workspaceChannelCreateSchema } from "@/lib/settings-schemas";

const mapSettingsError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	const conflict = phoneRoutingConflictResponse(error);
	if (conflict) return conflict;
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
		// A new channel's number must be in its WABA for this workspace's own
		// Meta token before the channel (and its webhook routing) is created.
		const identity = await verifyChannelIdentityChange({
			workspaceId,
			current: { phoneNumberId: "", wabaId: "" },
			next: { phoneNumberId: payload.phoneNumberId, wabaId: payload.wabaId },
		});
		if (!identity.ok) {
			return metaIdVerificationResponse(identity);
		}
		const channel = await createChannel({
			...payload,
			workspaceId,
			...(identity.verifiedPhoneOwnership
				? { verifiedPhoneOwnership: identity.verifiedPhoneOwnership }
				: {}),
		});
		const channels = await listChannels(workspaceId);
		return NextResponse.json({ channel, channels }, { status: 201 });
	} catch (error) {
		return mapSettingsError(error, "channel_create_failed");
	}
};
