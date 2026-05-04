import { auth } from "@repo/auth/server";
import {
	appendOutboundMessage,
	claimAcceptDraftInSupabase,
	createAdminClient,
} from "@repo/database";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveAuthorLabel = (
	metadata: Record<string, unknown> | undefined,
	email: string | undefined,
) => {
	const firstName =
		typeof metadata?.first_name === "string" ? metadata.first_name.trim() : "";
	const lastName =
		typeof metadata?.last_name === "string" ? metadata.last_name.trim() : "";
	const fullName = [firstName, lastName].filter(Boolean).join(" ");
	if (fullName) return fullName;
	for (const key of ["full_name", "name", "display_name"]) {
		const value = metadata?.[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return email?.split("@")[0] || "Operator";
};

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

	return {
		userId: authState.userId,
		workspaceId: access.workspace.id,
		authorLabel: resolveAuthorLabel(
			authState.user?.user_metadata as Record<string, unknown> | undefined,
			authState.user?.email,
		),
	};
};

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
		readonly draftId: string;
	}>;
}

const validateId = (value: string, label: string) => {
	const normalized = value.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error(`invalid_${label}`);
	}
	return normalized;
};

export const POST = async (_request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId, authorLabel } = await resolveInboxAccess();
		const { conversationId, draftId } = await context.params;
		const normalizedConversationId = validateId(
			conversationId,
			"conversation_id",
		);
		const normalizedDraftId = validateId(draftId, "draft_id");

		const admin = createAdminClient();

		// Claim-safe accept: atomically check pending status and transition.
		// Returns already_accepted if another concurrent call already accepted this draft,
		// preventing duplicate outbound messages.
		const claimResult = await claimAcceptDraftInSupabase(admin, {
			workspaceId,
			conversationId: normalizedConversationId,
			draftId: normalizedDraftId,
			userId,
		});

		if (claimResult.action === "not_found") {
			return NextResponse.json({ error: "draft_not_found" }, { status: 404 });
		}

		if (claimResult.action === "already_accepted") {
			// Idempotent — draft was already accepted; return 200 without creating a new message.
			return NextResponse.json(
				{ ok: true, alreadyAccepted: true, draftId: claimResult.draftId },
				{ status: 200 },
			);
		}

		if (claimResult.action === "not_pending") {
			return NextResponse.json({ error: "draft_not_pending" }, { status: 409 });
		}

		// claimResult.action === "claimed" — send the outbound message.
		//
		// KNOWN GAP: accept (mark status='accepted') and dispatch (appendOutboundMessage)
		// are two separate DB operations with no shared transaction. If dispatch fails
		// after the claim succeeds, the draft is stuck in 'accepted' with no message
		// dispatched. We mitigate this by attempting a rollback to 'pending' on failure
		// so the operator can retry. If the rollback also fails, we log a critical error
		// with the draftId so it can be recovered via DB admin.
		let message: { id: string } | null | undefined;
		try {
			message = await appendOutboundMessage(
				normalizedConversationId,
				{
					body: claimResult.content,
					sendMode: "freeform",
					authorLabel,
					createdBy: userId,
				},
				workspaceId,
			);
		} catch (dispatchError) {
			// Attempt rollback: reset the draft back to pending so the operator can retry.
			try {
				// biome-ignore lint/suspicious/noExplicitAny: new columns pending type regeneration
				await (admin as any)
					.from("message_drafts")
					.update({
						status: "pending",
						accepted_by: null,
						accepted_at: null,
						reviewed_by: null,
					})
					.eq("id", normalizedDraftId)
					.eq("workspace_id", workspaceId)
					.eq("status", "accepted");
			} catch (rollbackError) {
				// Rollback failed — draft is stuck accepted with no dispatch. Log critical.
				console.error(
					"[drafts-accept] CRITICAL: dispatch failed AND rollback failed — draft stuck accepted without message dispatch",
					{
						draftId: normalizedDraftId,
						workspaceId,
						dispatchError,
						rollbackError,
					},
				);
			}
			throw dispatchError;
		}

		if (!message) {
			// Conversation not found — attempt rollback of accept claim.
			try {
				// biome-ignore lint/suspicious/noExplicitAny: new columns pending type regeneration
				await (admin as any)
					.from("message_drafts")
					.update({
						status: "pending",
						accepted_by: null,
						accepted_at: null,
						reviewed_by: null,
					})
					.eq("id", normalizedDraftId)
					.eq("workspace_id", workspaceId)
					.eq("status", "accepted");
			} catch {
				console.error(
					"[drafts-accept] CRITICAL: conversation not found AND rollback failed",
					{
						draftId: normalizedDraftId,
						workspaceId,
					},
				);
			}
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ messageId: message.id }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message === "invalid_conversation_id" ||
				error.message === "invalid_draft_id")
		) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
		console.error("[drafts-accept] Error:", error);
		return NextResponse.json({ error: "draft_accept_failed" }, { status: 500 });
	}
};
