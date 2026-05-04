import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
import { NextResponse } from "next/server";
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

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId, draftId } = await context.params;
		const normalizedConversationId = validateId(
			conversationId,
			"conversation_id",
		);
		const normalizedDraftId = validateId(draftId, "draft_id");

		// Parse optional rejection reason from request body
		let reason: string | undefined;
		try {
			const body = await request.json();
			if (typeof body?.reason === "string" && body.reason.trim()) {
				reason = body.reason.trim();
			}
		} catch {
			// No body or invalid JSON — reason stays undefined
		}

		const admin = createAdminClient();
		const rejectedAt = new Date().toISOString();

		// biome-ignore lint/suspicious/noExplicitAny: new columns pending type regeneration
		const update = await (admin as any)
			.from("message_drafts")
			.update({
				status: "rejected",
				reviewed_by: userId,
				rejected_at: rejectedAt,
				rejected_reason: reason ?? null,
			})
			.eq("id", normalizedDraftId)
			.eq("workspace_id", workspaceId)
			.eq("conversation_id", normalizedConversationId)
			.eq("status", "pending")
			.select("id")
			.maybeSingle();

		if (update.error) {
			throw new Error(`reject draft: ${update.error.message}`);
		}

		if (!update.data) {
			return NextResponse.json(
				{ error: "draft_not_found_or_not_pending" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ ok: true });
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
		console.error("[drafts-reject] Error:", error);
		return NextResponse.json({ error: "draft_reject_failed" }, { status: 500 });
	}
};
