import {
	createAdminClient,
	getSettingsOverview,
	updateChannelSettings,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	metaIdVerificationResponse,
	phoneRoutingConflictResponse,
} from "@/lib/channel-identity-http";
import {
	saveWithOwnershipProof,
	verifyChannelIdentityChange,
} from "@/lib/meta-phone-ownership";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

const fieldSchema = z.object({
	field: z.enum([
		"displayName",
		"phoneNumberId",
		"wabaId",
		"phoneNumberE164",
		"isActive",
		"autoReplyMode",
		"autoReplyAgentId",
	]),
	value: z.union([
		z.string().trim(),
		z.boolean(),
		z.enum(["off", "draft", "auto_send"]),
		z.null(),
	]),
});

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { field, value } = fieldSchema.parse(await request.json());
		const admin = createAdminClient();

		// Read current settings, merge the changed field, then save all
		const current = await getSettingsOverview(workspaceId);
		const merged: {
			displayName: string;
			isActive: boolean;
			phoneNumberId: string;
			wabaId: string;
			phoneNumberE164: string;
			workspaceId: string;
			autoReplyMode?: "off" | "draft" | "auto_send";
			autoReplyAgentId?: string | null;
		} = {
			displayName: current.channel.displayName,
			isActive: current.channel.isActive,
			phoneNumberId: current.channel.phoneNumberId,
			wabaId: current.channel.wabaId,
			phoneNumberE164: current.channel.phoneNumberE164,
			workspaceId,
			autoReplyMode: current.channel.autoReplyMode,
			autoReplyAgentId: current.channel.autoReplyAgentId,
		};

		if (field === "autoReplyMode") {
			if (value !== "off" && value !== "draft" && value !== "auto_send") {
				return NextResponse.json(
					{ error: "invalid_auto_reply_mode" },
					{ status: 400 },
				);
			}
			if (value === "auto_send") {
				return NextResponse.json(
					{ error: "auto_reply_auto_send_disabled" },
					{ status: 400 },
				);
			}
			merged.autoReplyMode = value;
		} else if (field === "autoReplyAgentId") {
			if (value !== null && typeof value !== "string") {
				return NextResponse.json(
					{ error: "invalid_auto_reply_agent_id" },
					{ status: 400 },
				);
			}
			const nextAgentId =
				typeof value === "string" && value.length === 0 ? null : value;
			if (typeof nextAgentId === "string") {
				const agent = await admin
					.from("ai_agents")
					.select("id, is_active")
					.eq("workspace_id", workspaceId)
					.eq("id", nextAgentId)
					.maybeSingle();
				if (agent.error) {
					throw new Error(
						`auto_reply_agent_lookup_failed: ${agent.error.message}`,
					);
				}
				if (!agent.data || agent.data.is_active === false) {
					return NextResponse.json(
						{ error: "auto_reply_agent_not_found" },
						{ status: 400 },
					);
				}
			}
			merged.autoReplyAgentId = nextAgentId;
		} else {
			(merged as Record<string, unknown>)[field] = value;
		}

		// A new phone number ID (or WABA ID) is checked with this workspace's
		// own Meta token BEFORE it is saved: the number must be in the WABA.
		const identity =
			field === "phoneNumberId" || field === "wabaId"
				? await verifyChannelIdentityChange({
						workspaceId,
						current: {
							phoneNumberId: current.channel.phoneNumberId,
							wabaId: current.channel.wabaId,
						},
						next: {
							phoneNumberId: merged.phoneNumberId,
							wabaId: merged.wabaId,
						},
					})
				: ({ ok: true } as const);
		if (!identity.ok) {
			return metaIdVerificationResponse(identity);
		}

		// A claim of a number this workspace does not route yet needs the proof
		// even when the ids did not change (F4): saveWithOwnershipProof runs the
		// check and retries once when the adapter asks for it.
		const saved = await saveWithOwnershipProof({
			workspaceId,
			identity: {
				phoneNumberId: merged.phoneNumberId,
				wabaId: merged.wabaId,
			},
			proof: identity.verifiedPhoneOwnership,
			save: (proof) =>
				updateChannelSettings({
					...merged,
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
			{ error: error instanceof Error ? error.message : "field_update_failed" },
			{ status: 400 },
		);
	}
};
