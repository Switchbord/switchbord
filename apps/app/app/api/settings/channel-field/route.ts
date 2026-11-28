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

// One field (`{ field, value }`) or several (`{ updates: [...] }`). Several
// fields are all validated first and then written in ONE channel update, so
// a rejected field means nothing is saved (no partial write).
const requestSchema = z.union([
	fieldSchema,
	z.object({ updates: z.array(fieldSchema).min(1).max(7) }),
]);

type FieldUpdate = z.infer<typeof fieldSchema>;

type MergedChannelSettings = {
	displayName: string;
	isActive: boolean;
	phoneNumberId: string;
	wabaId: string;
	phoneNumberE164: string;
	workspaceId: string;
	autoReplyMode?: "off" | "draft" | "auto_send";
	autoReplyAgentId?: string | null;
};

/** A field the route refuses: a 400 with this code, and nothing is written. */
class FieldRejected extends Error {}

const applyUpdate = async (
	merged: MergedChannelSettings,
	{ field, value }: FieldUpdate,
	workspaceId: string,
): Promise<void> => {
	if (field === "autoReplyMode") {
		if (value !== "off" && value !== "draft" && value !== "auto_send") {
			throw new FieldRejected("invalid_auto_reply_mode");
		}
		if (value === "auto_send") {
			throw new FieldRejected("auto_reply_auto_send_disabled");
		}
		merged.autoReplyMode = value;
		return;
	}
	if (field === "autoReplyAgentId") {
		if (value !== null && typeof value !== "string") {
			throw new FieldRejected("invalid_auto_reply_agent_id");
		}
		const nextAgentId =
			typeof value === "string" && value.length === 0 ? null : value;
		if (typeof nextAgentId === "string") {
			const agent = await createAdminClient()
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
				throw new FieldRejected("auto_reply_agent_not_found");
			}
		}
		merged.autoReplyAgentId = nextAgentId;
		return;
	}
	(merged as Record<string, unknown>)[field] = value;
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const body = requestSchema.parse(await request.json());
		const updates = "updates" in body ? body.updates : [body];

		// Read current settings, merge the changed fields, then save all at once.
		const current = await getSettingsOverview(workspaceId);
		const merged: MergedChannelSettings = {
			displayName: current.channel.displayName,
			isActive: current.channel.isActive,
			phoneNumberId: current.channel.phoneNumberId,
			wabaId: current.channel.wabaId,
			phoneNumberE164: current.channel.phoneNumberE164,
			workspaceId,
			autoReplyMode: current.channel.autoReplyMode,
			autoReplyAgentId: current.channel.autoReplyAgentId,
		};

		for (const update of updates) {
			await applyUpdate(merged, update, workspaceId);
		}

		// A new phone number ID (or WABA ID) is checked with this workspace's
		// own Meta token BEFORE it is saved: the number must be in the WABA.
		const changesIdentity = updates.some(
			(update) => update.field === "phoneNumberId" || update.field === "wabaId",
		);
		const identity = changesIdentity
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
		if (error instanceof FieldRejected) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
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
