// BORD-346: pin / mute / close conversation actions API.
// Pause Robot: pause_robot / unpause_robot (per-conversation GBCA silence).
// BORD-1008: block_inbound / unblock_inbound (per-conversation inbound kill switch).
//
// PATCH /api/inbox/conversations/[conversationId]/actions
//   body: { action: "pin" | "unpin" | "mute" | "unmute" | "close" | "reopen" |
//                   "pause_robot" | "unpause_robot" |
//                   "block_inbound" | "unblock_inbound" | ...,
//           muteUntil?: ISO-8601 | "infinity",
//           robotPauseUntil?: ISO-8601 | "infinity" }
//
// All mutations are workspace-scoped: we load the conversation first and
// reject if the workspace doesn't match the operator's active workspace.

import { auth } from "@repo/auth/server";
import {
	cancelPendingProactiveDraftsInSupabase,
	createAdminClient,
	expirePendingConversationDraftsInSupabase,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const actionSchema = z
	.object({
		action: z.enum([
			"pin",
			"unpin",
			"mute",
			"unmute",
			"archive",
			"unarchive",
			"close", // legacy alias for archive
			"reopen", // legacy alias for unarchive
			"mark_unread",
			"unflag",
			"pause_robot",
			"unpause_robot",
			"block_inbound",
			"unblock_inbound",
		]),
		muteUntil: z.string().optional(),
		robotPauseUntil: z.string().optional(),
	})
	.superRefine((value, ctx) => {
		if (value.action === "mute" && !value.muteUntil) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["muteUntil"],
				message: "muteUntil required for mute action",
			});
		}
		if (value.action === "pause_robot" && !value.robotPauseUntil) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["robotPauseUntil"],
				message: "robotPauseUntil required for pause_robot action",
			});
		}
		if (
			value.action === "pause_robot" &&
			value.robotPauseUntil &&
			value.robotPauseUntil !== "infinity"
		) {
			const ts = Date.parse(value.robotPauseUntil);
			if (!Number.isFinite(ts)) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["robotPauseUntil"],
					message: "robotPauseUntil must be ISO-8601 or infinity",
				});
			}
		}
	});

interface RouteContext {
	readonly params: Promise<{ readonly conversationId: string }>;
}

const cancelPendingRobotWorkBestEffort = async (input: {
	readonly admin: ReturnType<typeof createAdminClient>;
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly now: string;
	readonly agentCancelReason: string;
	readonly draftExpireReason: string;
}) => {
	const {
		admin,
		workspaceId,
		conversationId,
		now,
		agentCancelReason,
		draftExpireReason,
	} = input;
	try {
		await cancelPendingProactiveDraftsInSupabase(admin, {
			workspaceId,
			conversationId,
		});
	} catch (cancelError) {
		console.warn(
			"[conversation-action] cancel pending proactive drafts failed",
			cancelError,
		);
		captureException(cancelError);
	}
	try {
		// biome-ignore lint/suspicious/noExplicitAny: outbox payload filter
		await (admin as any)
			.from("outbox_jobs")
			.update({
				status: "cancelled",
				last_error: agentCancelReason,
				finished_at: now,
			})
			.eq("workspace_id", workspaceId)
			.eq("job_type", "agent.run")
			.in("status", ["pending", "rate_limited"])
			.like("dedupe_key", `agent.run:${conversationId}:%`);
	} catch (agentCancelError) {
		console.warn(
			"[conversation-action] cancel pending agent.run jobs failed",
			agentCancelError,
		);
		captureException(agentCancelError);
	}
	try {
		await expirePendingConversationDraftsInSupabase(admin, {
			workspaceId,
			conversationId,
			reason: draftExpireReason,
		});
	} catch (expireError) {
		console.warn(
			"[conversation-action] expire pending message drafts failed",
			expireError,
		);
		captureException(expireError);
	}
};

const writeConversationActionAuditBestEffort = async (input: {
	readonly admin: ReturnType<typeof createAdminClient>;
	readonly workspaceId: string;
	readonly actorUserId: string;
	readonly conversationId: string;
	readonly action: "block_inbound" | "unblock_inbound";
	readonly inboundBlockedAt: string | null;
}) => {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: audit_logs insert shape
		await (input.admin as any).from("audit_logs").insert({
			workspace_id: input.workspaceId,
			actor_user_id: input.actorUserId,
			actor_type: "operator",
			action: input.action,
			entity_type: "conversation",
			entity_id: input.conversationId,
			resource_type: "conversation",
			resource_id: input.conversationId,
			details: {
				conversationId: input.conversationId,
				inbound_blocked_at: input.inboundBlockedAt,
			},
			metadata: {
				summary: `${input.action} conversation ${input.conversationId}`,
				conversationId: input.conversationId,
				inbound_blocked_at: input.inboundBlockedAt,
			},
		});
	} catch (auditError) {
		console.warn("[conversation-action] audit log insert failed", auditError);
		captureException(auditError);
	}
};

export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});
		if (access.status !== "active" || !access.workspace) {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		const workspaceId = access.workspace.id;
		const { conversationId } = await context.params;
		const normalizedId = conversationId.trim();
		if (!normalizedId || normalizedId.length > 128) {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}

		const parsed = actionSchema.safeParse(await request.json());
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_payload", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		const admin = createAdminClient();

		const conv = await admin
			.from("conversations")
			.select("id, workspace_id")
			.eq("id", normalizedId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		if (conv.error) {
			console.error("[conversation-action] load error", conv.error);
			captureException(conv.error);
			return NextResponse.json({ error: "load_failed" }, { status: 500 });
		}
		if (!conv.data) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}

		const now = new Date().toISOString();
		if (parsed.data.action === "unflag") {
			// biome-ignore lint/suspicious/noExplicitAny: additive migration lags generated types.
			const unflagged = await (admin as any)
				.from("conversation_flag_instances")
				.update({
					deactivated_at: now,
					deactivated_by_user_id: authState.userId,
				})
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", normalizedId)
				.is("deactivated_at", null)
				.select("id");
			if (unflagged.error) {
				console.error("[conversation-action] unflag error", unflagged.error);
				captureException(unflagged.error);
				return NextResponse.json({ error: "update_failed" }, { status: 500 });
			}
			return NextResponse.json({
				ok: true,
				conversation: { id: normalizedId, activeFlags: [] },
				unflaggedCount: unflagged.data?.length ?? 0,
			});
		}
		const patch: Record<string, unknown> = {};
		switch (parsed.data.action) {
			case "pin":
				patch.pinned_at = now;
				break;
			case "unpin":
				patch.pinned_at = null;
				break;
			case "mute":
				patch.muted_until = parsed.data.muteUntil;
				break;
			case "unmute":
				patch.muted_until = null;
				break;
			case "archive":
			case "close":
				patch.closed_at = now;
				patch.archived_at = now;
				break;
			case "unarchive":
			case "reopen":
				patch.closed_at = null;
				patch.archived_at = null;
				break;
			case "mark_unread":
				patch.unread_count = 1;
				break;
			case "pause_robot":
				patch.robot_paused_until = parsed.data.robotPauseUntil;
				break;
			case "unpause_robot":
				patch.robot_paused_until = null;
				break;
			case "block_inbound":
				patch.inbound_blocked_at = now;
				break;
			case "unblock_inbound":
				patch.inbound_blocked_at = null;
				break;
		}

		// biome-ignore lint/suspicious/noExplicitAny: columns are new; types will catch up
		const updated = await (admin as any)
			.from("conversations")
			.update(patch)
			.eq("id", normalizedId)
			.eq("workspace_id", workspaceId)
			.select(
				"id, pinned_at, muted_until, robot_paused_until, inbound_blocked_at, closed_at, archived_at",
			)
			.single();

		if (updated.error) {
			console.error("[conversation-action] update error", updated.error);
			captureException(updated.error);
			return NextResponse.json({ error: "update_failed" }, { status: 500 });
		}

		if (parsed.data.action === "pause_robot") {
			await cancelPendingRobotWorkBestEffort({
				admin,
				workspaceId,
				conversationId: normalizedId,
				now,
				agentCancelReason: "cancelled_robot_paused",
				draftExpireReason: "robot_paused",
			});
		}

		if (parsed.data.action === "block_inbound") {
			await cancelPendingRobotWorkBestEffort({
				admin,
				workspaceId,
				conversationId: normalizedId,
				now,
				agentCancelReason: "cancelled_inbound_blocked",
				draftExpireReason: "inbound_blocked",
			});
			await writeConversationActionAuditBestEffort({
				admin,
				workspaceId,
				actorUserId: authState.userId,
				conversationId: normalizedId,
				action: "block_inbound",
				inboundBlockedAt:
					typeof updated.data?.inbound_blocked_at === "string"
						? updated.data.inbound_blocked_at
						: now,
			});
		}

		if (parsed.data.action === "unblock_inbound") {
			await writeConversationActionAuditBestEffort({
				admin,
				workspaceId,
				actorUserId: authState.userId,
				conversationId: normalizedId,
				action: "unblock_inbound",
				inboundBlockedAt: null,
			});
		}

		return NextResponse.json({ ok: true, conversation: updated.data });
	} catch (error) {
		console.error("[conversation-action] unhandled", error);
		captureException(error);
		return NextResponse.json({ error: "unhandled" }, { status: 500 });
	}
};
