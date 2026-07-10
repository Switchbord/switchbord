// BORD-346: pin / mute / close conversation actions API.
//
// PATCH /api/inbox/conversations/[conversationId]/actions
//   body: { action: "pin" | "unpin" | "mute" | "unmute" | "close" | "reopen",
//           muteUntil?: ISO-8601 | "infinity" }
//
// All mutations are workspace-scoped: we load the conversation first and
// reject if the workspace doesn't match the operator's active workspace.

import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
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
		]),
		muteUntil: z.string().optional(),
	})
	.superRefine((value, ctx) => {
		if (value.action === "mute" && !value.muteUntil) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["muteUntil"],
				message: "muteUntil required for mute action",
			});
		}
	});

interface RouteContext {
	readonly params: Promise<{ readonly conversationId: string }>;
}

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

		// Ensure workspace ownership.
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
			// Retain history and deactivate only current instances. A later matching
			// inbound chat can activate the conversation again through the DB trigger.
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
			case "close": // legacy alias
				patch.closed_at = now;
				patch.archived_at = now;
				break;
			case "unarchive":
			case "reopen": // legacy alias
				patch.closed_at = null;
				patch.archived_at = null;
				break;
			case "mark_unread":
				patch.unread_count = 1;
				break;
		}

		// biome-ignore lint/suspicious/noExplicitAny: columns are new; types will catch up
		const updated = await (admin as any)
			.from("conversations")
			.update(patch)
			.eq("id", normalizedId)
			.eq("workspace_id", workspaceId)
			.select("id, pinned_at, muted_until, closed_at, archived_at")
			.single();

		if (updated.error) {
			console.error("[conversation-action] update error", updated.error);
			captureException(updated.error);
			return NextResponse.json({ error: "update_failed" }, { status: 500 });
		}

		return NextResponse.json({ ok: true, conversation: updated.data });
	} catch (error) {
		console.error("[conversation-action] unhandled", error);
		captureException(error);
		return NextResponse.json({ error: "unhandled" }, { status: 500 });
	}
};
