import {
	deactivateChannel,
	listChannels,
	updateChannel,
	type VerifiedPhoneOwnership,
} from "@repo/database";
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
	const conflict = phoneRoutingConflictResponse(error);
	if (conflict) return conflict;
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
		// Workspace-scoped list: another workspace's channel is not found.
		const existing = (await listChannels(workspaceId)).find(
			(item) => item.id === channelId,
		);
		if (!existing) {
			return NextResponse.json(
				{ error: "workspace_channel_not_found" },
				{ status: 404 },
			);
		}
		const next = {
			phoneNumberId: payload.phoneNumberId ?? existing.phoneNumberId,
			wabaId: payload.wabaId ?? existing.wabaId,
		};
		let verifiedPhoneOwnership: VerifiedPhoneOwnership | undefined;
		if (payload.phoneNumberId !== undefined || payload.wabaId !== undefined) {
			const identity = await verifyChannelIdentityChange({
				workspaceId,
				current: {
					phoneNumberId: existing.phoneNumberId,
					wabaId: existing.wabaId,
				},
				next,
			});
			if (!identity.ok) {
				return metaIdVerificationResponse(identity);
			}
			verifiedPhoneOwnership = identity.verifiedPhoneOwnership;
		}
		// Reactivating a channel whose number nobody routes any more needs the
		// Meta proof too (F4): saveWithOwnershipProof asks for it on demand.
		const saved = await saveWithOwnershipProof({
			workspaceId,
			identity: next,
			proof: verifiedPhoneOwnership,
			save: (proof) =>
				updateChannel({
					...payload,
					workspaceId,
					channelId,
					...(proof ? { verifiedPhoneOwnership: proof } : {}),
				}),
		});
		if (!saved.ok) {
			return metaIdVerificationResponse(saved);
		}
		const channels = await listChannels(workspaceId);
		return NextResponse.json({ channel: saved.value, channels });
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
