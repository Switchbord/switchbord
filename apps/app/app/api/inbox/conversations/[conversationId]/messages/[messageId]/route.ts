/**
 * Draft message actions — approve, dismiss.
 *
 * PATCH: Update message status (approve: draft → queued)
 * DELETE: Dismiss a draft message
 */

import { analytics, flushAnalyticsBackground } from "@repo/analytics/server";
import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	ringOutboxDoorbellByDedupeKey,
	softDeleteMessageInSupabase,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { userId: authState.userId, workspaceId: access.workspace.id };
};

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
		readonly messageId: string;
	}>;
}

const approveSchema = z.object({
	action: z.literal("approve"),
	body: z.string().trim().min(1).max(4096).optional(),
});

/**
 * PATCH — Approve a draft message (change status from 'draft' to 'queued'),
 * or update draft content before approving.
 */
export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId, messageId } = await context.params;
		const payload = approveSchema.safeParse(await request.json());

		if (!payload.success) {
			return NextResponse.json(
				{
					error: "invalid_request",
					issues: payload.error.flatten(),
				},
				{ status: 400 },
			);
		}

		const admin = createAdminClient();

		// Load the draft message to verify it exists and is a draft
		const msgResult = await admin
			.from("messages")
			.select(
				"id, status, body, conversation_id, workspace_id, channel_id, contact_id, send_mode, template_name, payload",
			)
			.eq("id", messageId)
			.eq("conversation_id", conversationId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();

		if (msgResult.error || !msgResult.data) {
			return NextResponse.json({ error: "message_not_found" }, { status: 404 });
		}

		const message = msgResult.data;

		if (message.status !== "draft") {
			return NextResponse.json({ error: "message_not_draft" }, { status: 409 });
		}
		const messagePayload =
			message.payload && typeof message.payload === "object"
				? (message.payload as Record<string, unknown>)
				: null;
		if (typeof messagePayload?.deletedAt === "string") {
			return NextResponse.json({ error: "message_deleted" }, { status: 409 });
		}

		const conversationResult = await admin
			.from("conversations")
			.select("id, channel_id")
			.eq("id", conversationId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		if (conversationResult.error) {
			throw new Error(
				`Failed to load conversation for draft approval: ${conversationResult.error.message}`,
			);
		}
		if (!conversationResult.data) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}
		const channelResult = await admin
			.from("channels")
			.select("id, provider")
			.eq("id", conversationResult.data.channel_id)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		if (channelResult.error) {
			throw new Error(
				`Failed to load channel for draft approval: ${channelResult.error.message}`,
			);
		}
		const isWebsiteWidget = channelResult.data?.provider === "website_widget";
		if (
			isWebsiteWidget &&
			message.send_mode &&
			message.send_mode !== "freeform"
		) {
			return NextResponse.json(
				{ error: "unsupported_channel_provider" },
				{ status: 400 },
			);
		}

		// If body was provided, update the message body first
		const updatedBody = payload.data.body ?? message.body;
		const nextStatus = isWebsiteWidget ? "sent" : "queued";

		const updateResult = await admin
			.from("messages")
			.update({
				status: nextStatus,
				body: updatedBody,
			})
			.eq("id", messageId)
			.eq("workspace_id", workspaceId)
			.select("id")
			.single();

		if (updateResult.error) {
			throw new Error(`Failed to approve draft: ${updateResult.error.message}`);
		}

		if (!isWebsiteWidget) {
			// Queue dispatch outbox job directly for WhatsApp channels only.
			const outboxInsert = await admin.from("outbox_jobs").insert({
				workspace_id: message.workspace_id,
				job_type: "message.dispatch",
				status: "pending",
				priority: 80,
				scheduled_at: new Date().toISOString(),
				attempt_count: 0,
				max_attempts: 10,
				dedupe_key: `${conversationId}:${messageId}`,
				payload: {
					body: updatedBody,
					conversationId,
					messageId,
					sendMode: message.send_mode ?? "freeform",
					templateName: message.template_name,
				},
			});
			// BORD-1091: post-commit doorbell (no-op unless OUTBOX_DOORBELL=sqs).
			await ringOutboxDoorbellByDedupeKey(admin, {
				workspaceId: message.workspace_id,
				dedupeKey: `${conversationId}:${messageId}`,
				writeError: outboxInsert.error,
			});
		}

		analytics?.capture({
			distinctId: "operator",
			event: "draft_approved",
			properties: { conversationId, messageId },
		});
		// Fire-and-forget: don't block the response on a PostHog network flush.
		flushAnalyticsBackground();

		return NextResponse.json({ approved: true, messageId }, { status: 200 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[draft-approve] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "approve_failed" }, { status: 500 });
	}
};

/**
 * DELETE — Dismiss (delete) a draft message.
 */
export const DELETE = async (_request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId, messageId } = await context.params;
		const message = await softDeleteMessageInSupabase(createAdminClient(), {
			workspaceId,
			conversationId,
			messageId,
			deletedBy: userId,
		});

		if (!message) {
			return NextResponse.json({ error: "message_not_found" }, { status: 404 });
		}

		analytics?.capture({
			distinctId: userId,
			event: "message_soft_deleted",
			properties: { conversationId, messageId },
		});
		// Fire-and-forget: don't block the response on a PostHog network flush.
		flushAnalyticsBackground();

		return NextResponse.json({ deleted: true, message }, { status: 200 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[message-soft-delete] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "soft_delete_failed" }, { status: 500 });
	}
};
